import DMCore
import DMSpec
import Foundation
import Testing

@testable import DMQuery

@Suite struct LoadTests {
    private func loadOrders(_ engine: DuckDBEngine) async throws -> DataSource {
        try await engine.loadDataSource(.url(Fixtures.orders))
    }

    @Test func `orders csv loads with 50 rows, the right types and its nulls`() async throws {
        let engine = try makeEngine()
        let dataSource = try await loadOrders(engine)
        #expect(dataSource.id == "orders")
        #expect(dataSource.name == "Orders")
        #expect(
            dataSource.connection
                == .file(FileConnection(fileName: "orders.csv", format: .csv, embedded: false)))

        let types = Dictionary(
            uniqueKeysWithValues: dataSource.fields.map { ($0.id.string, $0.dataType) })
        #expect(types["order_id"] == .string)
        #expect(types["order_date"] == .date)
        #expect(types["ship_date"] == .date)
        #expect(types["region"] == .string)
        #expect(types["sales"] == .float)
        #expect(types["quantity"] == .integer)
        #expect(types["discount"] == .float)
        #expect(types["profit"] == .float)
        #expect(dataSource.fields.count == 15)

        let sales = try #require(dataSource.fields.first { $0.id == "sales" })
        #expect(sales.role == .measure && sales.kind == .continuous)
        #expect(sales.defaultAggregation == .sum)
        let city = try #require(dataSource.fields.first { $0.id == "city" })
        #expect(city.role == .dimension && city.base.geoRole == .city)
        let state = try #require(dataSource.fields.first { $0.id == "state" })
        #expect(state.base.geoRole == .state)

        let counts = try await engine.run(
            """
            SELECT count(*) AS n, count(ship_date) AS ship, count(city) AS city,
                   count(segment) AS segment, count(discount) AS discount, count(profit) AS profit,
                   count(DISTINCT order_id) AS orders, count(DISTINCT customer_name) AS customers
            FROM "dsv_orders"
            """)
        func value(_ name: String) -> Int64? {
            guard case .int64(let values)? = counts.column(named: name)?.data else { return nil }
            return values[0]
        }
        #expect(value("n") == 50)
        #expect(value("ship") == 49)  // ORD-1046
        #expect(value("city") == 49)  // ORD-1043
        #expect(value("segment") == 49)  // ORD-1041
        #expect(value("discount") == 48)  // ORD-1012, ORD-1034
        #expect(value("profit") == 48)  // ORD-1021, ORD-1038
        #expect(value("orders") == 46)
        #expect(value("customers") == 12)
    }

    @Test func `orders csv keeps its Unicode and quoted values`() async throws {
        let engine = try makeEngine()
        _ = try await loadOrders(engine)
        let result = try await engine.run(
            "SELECT DISTINCT city FROM \"dsv_orders\" WHERE city IS NOT NULL")
        let column = try #require(result.columns.first)
        let cities = Set((0..<result.rowCount).compactMap { column.text(at: $0) })
        for expected in [
            "Kraków", "Łódź", "東京", "Zürich", "São Paulo", "Malmö", "Reykjavík", "San José",
        ] {
            #expect(cities.contains(expected), "missing \(expected)")
        }
        let products = try await engine.run(
            "SELECT product FROM \"dsv_orders\" WHERE product LIKE 'Desk Lamp%' OR product LIKE 'Monitor 27%'"
        )
        let names = Set((0..<products.rowCount).compactMap { products.columns[0].text(at: $0) })
        #expect(names.contains("Desk Lamp, Brass"))
        #expect(names.contains("Monitor 27\" 4K"))
    }

    @Test func `orders csv matches the expected answers`() async throws {
        let engine = try makeEngine()
        _ = try await loadOrders(engine)
        let expected = try Data(
            contentsOf: Fixtures.folder.appending(path: "expected/sales-by-region.json"))
        let json = try #require(try JSONSerialization.jsonObject(with: expected) as? [String: Any])
        let rows = try #require(json["result"] as? [[String: Any]])
        let result = try await engine.run(
            "SELECT region, SUM(sales) AS sum_sales FROM \"dsv_orders\" GROUP BY region ORDER BY region"
        )
        #expect(result.rowCount == rows.count)
        for (index, row) in rows.enumerated() {
            #expect(result.columns[0].text(at: index) == row["region"] as? String)
            guard case .double(let sums) = result.columns[1].data else { throw ColumnMismatch() }
            #expect(abs(sums[index] - (row["sum_sales"] as? Double ?? .nan)) < 1e-6)
        }
    }

    @Test func `a changed type is cast in the view, with TRY_CAST`() async throws {
        let engine = try makeEngine()
        var dataSource = try await loadOrders(engine)
        // quantity as text, sales as whole numbers, order_date as text
        dataSource = try setFieldDataType(dataSource, "quantity", .string)
        dataSource = try setFieldDataType(dataSource, "order_date", .string)
        dataSource = try setFieldDataType(dataSource, "city", .integer)
        try await engine.refreshView(dataSource)
        let result = try await engine.run(
            "SELECT quantity, order_date, city FROM \"dsv_orders\" WHERE order_id = 'ORD-1001'")
        #expect(result.columns[0].sqlType == "VARCHAR")
        #expect(result.columns[0].text(at: 0) == "5")
        #expect(result.columns[1].sqlType == "VARCHAR")
        #expect(result.columns[1].text(at: 0) == "2023-01-05")
        // Values that don't convert become null
        #expect(result.columns[2].sqlType == "BIGINT")
        #expect(result.columns[2].text(at: 0) == nil)
    }

    @Test func `reloading keeps the user's edits on columns that are still there`() async throws {
        let engine = try makeEngine()
        var dataSource = try await loadOrders(engine)
        dataSource = try renameField(dataSource, "sales", "Revenue")
        dataSource = try setFieldHidden(dataSource, "profit", true)
        dataSource = try setFieldDataType(dataSource, "quantity", .string)
        dataSource.weekStart = .monday

        // A new file: `profit` is gone, `bonus` is new, `region` is now a number
        let folder = engine.workingFolder.appending(path: "incoming", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appending(path: "orders.csv")
        try "order_id,region,sales,quantity,bonus\nA1,1,10.5,2,x\nA2,2,20,3,y\n"
            .write(to: file, atomically: true, encoding: .utf8)

        let reloaded = try await engine.loadDataSource(.url(file), existing: dataSource)
        #expect(reloaded.id == "orders")
        #expect(reloaded.weekStart == .monday)
        let ids = reloaded.fields.map(\.id.string)
        #expect(ids == ["order_id", "region", "sales", "quantity", "bonus"])
        // Kept as the user left it
        let sales = try #require(reloaded.fields.first { $0.id == "sales" })
        #expect(sales.name == "Revenue")
        let quantity = try #require(reloaded.fields.first { $0.id == "quantity" })
        #expect(quantity.dataType == .string)
        // The view reflects them: quantity is text, though the file has numbers
        let result = try await engine.run(
            "SELECT quantity, sales FROM \"dsv_orders\" ORDER BY order_id")
        #expect(result.columns[0].text(at: 0) == "2")
        #expect(result.columns[0].sqlType == "VARCHAR")
        #expect(result.rowCount == 2)
        // A new column is inferred
        let bonus = try #require(reloaded.fields.first { $0.id == "bonus" })
        #expect(bonus.dataType == .string)
    }

    @Test func `an extract filter applies when loading`() async throws {
        let engine = try makeEngine()
        let dataSource = try await engine.loadDataSource(
            .url(Fixtures.orders),
            options: LoadOptions(id: "east", extractWhere: "\"region\" = 'East'"))
        #expect(dataSource.id == "east")
        let result = try await engine.run(
            "SELECT count(*) AS n, count(DISTINCT region) AS r FROM \"dsv_east\"")
        #expect(result.columns[1].data == .int64([1]))
        guard case .int64(let n) = result.columns[0].data else { throw ColumnMismatch() }
        #expect(n[0] > 0 && n[0] < 50)
    }

    @Test func `text columns of numbers and dates get those types`() async throws {
        let engine = try makeEngine()
        // Mixed enough that DuckDB's own sniffer keeps `code` and `day` as text
        let csv =
            "id,amount,day,code,flag\n"
            + (1...40).map {
                "\($0),\($0).5,2024-02-\(String(format: "%02d", ($0 % 28) + 1)),00\($0),true"
            }
            .joined(separator: "\n")
            + "\n41,N/A,2024-03-01,x,false\n"
        let dataSource = try await engine.loadDataSource(.bytes(name: "mixed.csv", Data(csv.utf8)))
        func type(_ id: String) -> DataType? {
            dataSource.fields.first { $0.id.string == id }?.dataType
        }
        #expect(type("code") == .string)  // leading zeros stay text
        #expect(type("flag") == .boolean)
        #expect(type("id") == .integer)
        let view = try await engine.run("SELECT * FROM \"dsv_mixed\"")
        #expect(view.rowCount == 41)
    }

    @Test func `parquet and json load`() async throws {
        let engine = try makeEngine()
        let orders = try await loadOrders(engine)
        let parquet = try await engine.exportParquet(orders.id)
        #expect(parquet.count > 1000)
        #expect(parquet.prefix(4) == Data("PAR1".utf8))
        #expect(parquet.suffix(4) == Data("PAR1".utf8))

        let fromParquet = try await engine.loadDataSource(
            .bytes(name: "orders copy.parquet", parquet))
        #expect(fromParquet.id == "orders_copy")
        let same = try await engine.run(
            """
            SELECT (SELECT count(*) FROM "dsv_orders_copy") AS n,
                   (SELECT count(*) FROM (SELECT * FROM "ds_orders" EXCEPT SELECT * FROM "ds_orders_copy")) AS diff
            """)
        #expect(same.columns[0].data == .int64([50]))
        #expect(same.columns[1].data == .int64([0]))
        // Types survive the round trip
        #expect(fromParquet.fields.map(\.dataType) == orders.fields.map(\.dataType))

        let json = #"[{"a":1,"b":"x","c":null},{"a":2,"b":"y","c":3.5}]"#
        let fromJSON = try await engine.loadDataSource(.bytes(name: "rows.json", Data(json.utf8)))
        #expect(fromJSON.fields.map(\.id.string) == ["a", "b", "c"])
        let lines = try await engine.loadDataSource(
            .bytes(name: "rows.jsonl", Data("{\"a\":1}\n{\"a\":2}\n".utf8)))
        let count = try await engine.run(
            "SELECT count(*) AS n FROM \"dsv_rows_2\"".replacingOccurrences(
                of: "rows_2", with: lines.id.string))
        #expect(count.columns[0].data == .int64([2]))
    }

    @Test func `exported parquet uses the pinned conservative options`() async throws {
        let engine = try makeEngine()
        let orders = try await loadOrders(engine)
        let parquet = try await engine.exportParquet(orders.id)
        let file = engine.workingFolder.appending(path: "check.parquet")
        try parquet.write(to: file)
        let meta = try await engine.run(
            "SELECT DISTINCT compression FROM parquet_metadata('\(file.path)')")
        #expect(meta.columns[0].text(at: 0)?.uppercased() == "SNAPPY")
        let created = try await engine.run(
            "SELECT created_by, format_version FROM parquet_file_metadata('\(file.path)')")
        #expect(created.columns.count == 2)
        #expect(created.columns[1].text(at: 0) == "1")
    }

    @Test func `the file is cloned into the working folder and removed afterwards`() async throws {
        let engine = try makeEngine()
        _ = try await loadOrders(engine)
        let files = try FileManager.default.contentsOfDirectory(
            atPath: engine.workingFolder.appending(path: "files").path)
        #expect(files.isEmpty)
        // The original is untouched
        #expect(FileManager.default.fileExists(atPath: Fixtures.orders.path))
    }

    @Test func `unsupported files and a missing file are typed errors`() async throws {
        let engine = try makeEngine()
        await #expect(throws: DuckDBError.unsupportedFile("notes.docx")) {
            try await engine.loadDataSource(.bytes(name: "notes.docx", Data()))
        }
        await #expect(throws: DuckDBError.self) {
            try await engine.loadDataSource(.url(URL(filePath: "/nonexistent/orders.csv")))
        }
    }

    @Test func `a source can be dropped`() async throws {
        let engine = try makeEngine()
        let dataSource = try await loadOrders(engine)
        try await engine.dropDataSource(dataSource.id)
        await #expect(throws: DuckDBError.self) {
            try await engine.run("SELECT * FROM \"dsv_orders\"")
        }
    }

    @Test func `file names make ids`() {
        #expect(idFromFileName("Orders 2024.csv") == "orders_2024")
        #expect(idFromFileName("  --Sales (EU)--.parquet") == "sales_eu")
        #expect(idFromFileName("東京 データ.json") == "東京_データ")
        #expect(idFromFileName("...csv") == "data")
        #expect(idFromFileName("noextension") == "noextension")
    }

    @Test func `the view SQL quotes every name`() throws {
        let dataSource = DataSource(
            id: "o\"1", name: "O",
            connection: .file(FileConnection(fileName: "o.csv", format: .csv, embedded: false)),
            fields: [
                .column(
                    ColumnField(
                        base: FieldBase(
                            id: "a b", name: "A", dataType: .integer, role: .measure,
                            kind: .continuous,
                            defaultAggregation: .sum),
                        column: "a\"b"))
            ], weekStart: .sunday)
        let sql = try buildViewSQL(
            dataSource, columns: [ColumnInfo(name: "a\"b", sqlType: "VARCHAR")])
        #expect(
            sql
                == "CREATE OR REPLACE VIEW \"dsv_o\"\"1\" AS SELECT TRY_CAST(\"a\"\"b\" AS BIGINT) AS \"a b\" FROM \"ds_o\"\"1\""
        )
        #expect(throws: DuckDBError.columnNotLoaded("a\"b")) {
            try buildViewSQL(dataSource, columns: [])
        }
    }
}
