import DMQuery
import Foundation
import PostgresNIO
import Testing

@testable import DMPostgres

// Column types come from the database: each OID picks the DuckDB type and the binary reader,
// as server/src/arrow.ts does on the web.

@Suite struct ColumnPlanTests {
    @Test(arguments: [
        (UInt32(16), AppendType.boolean), (21, .integer), (23, .integer), (20, .bigint),
        (700, .double), (701, .double), (1700, .double), (1082, .date), (1114, .timestamp),
        (1184, .timestamp), (25, .varchar), (1043, .varchar), (2950, .varchar), (114, .varchar),
        (1186, .varchar), (1007, .varchar),
    ])
    func `each Postgres type becomes one DuckDB type`(oid: UInt32, type: AppendType) {
        #expect(ColumnPlan(typeOid: oid).appendType == type)
    }

    @Test func `the SELECT casts to the type the reader expects, schema-qualified`() {
        #expect(ColumnPlan(typeOid: 21).wireType == "pg_catalog.int4")
        #expect(ColumnPlan(typeOid: 1184).wireType == "pg_catalog.timestamp")
        #expect(ColumnPlan(typeOid: 1700).wireType == "pg_catalog.text")
        #expect(ColumnPlan(typeOid: 3802).wireType == "pg_catalog.text")
    }

    private func cell(_ write: (inout ByteBuffer) -> Void) -> ByteBuffer {
        var buffer = ByteBuffer()
        write(&buffer)
        return buffer
    }

    @Test func `binary values are read by their plan`() throws {
        var bool = ColumnBuilder(.boolean)
        _ = try bool.append(cell { $0.writeInteger(UInt8(1)) })
        _ = try bool.append(nil)
        guard case .boolean(let bools) = bool.finish() else {
            Issue.record()
            return
        }
        #expect(bools == [true, nil])

        var real = ColumnBuilder(.real)
        _ = try real.append(cell { $0.writeInteger(Float(0.1).bitPattern) })
        guard case .double(let reals) = real.finish() else {
            Issue.record()
            return
        }
        // The float's shortest decimal, as Postgres prints it: not 0.10000000149011612
        #expect(reals == [0.1])

        var numeric = ColumnBuilder(.numeric)
        for text in ["12.50", "NaN", "-Infinity", "1e400"] {
            _ = try numeric.append(cell { $0.writeString(text) })
        }
        guard case .double(let numbers) = numeric.finish() else {
            Issue.record()
            return
        }
        #expect(numbers[0] == 12.5)
        #expect(numbers[1]!.isNaN)
        #expect(numbers[2] == -.infinity)
        #expect(numbers[3] == .infinity)
    }

    @Test func `dates and timestamps move from 2000 to 1970, infinity and BC become null`() throws {
        var dates = ColumnBuilder(.date)
        // 2000-01-01, 2023-01-05, infinity, -infinity, 4713 BC
        for days: Int32 in [0, 8405, .max, .min, -2_451_545] {
            _ = try dates.append(cell { $0.writeInteger(days) })
        }
        guard case .date(let values) = dates.finish() else {
            Issue.record()
            return
        }
        #expect(values == [10_957, 19_362, nil, nil, nil])

        var stamps = ColumnBuilder(.timestamp)
        for micros: Int64 in [0, 1_500_000, .max, .min] {
            _ = try stamps.append(cell { $0.writeInteger(micros) })
        }
        guard case .timestamp(let times) = stamps.finish() else {
            Issue.record()
            return
        }
        #expect(times == [946_684_800_000_000, 946_684_801_500_000, nil, nil])
    }

    @Test func `bytes of the wrong size are refused, not misread`() {
        var integer = ColumnBuilder(.integer)
        #expect(throws: DatabaseError.self) {
            _ = try integer.append(cell { $0.writeInteger(Int64(7)) })
        }
    }

    @Test func `a FETCH asks for one row first, then about 4 MB by the widest row`() {
        var sizer = ChunkSizer(maxRows: 10_000)
        #expect(sizer.next(left: 1_000_000) == 1)
        sizer.weigh(rowBytes: 1000)
        #expect(sizer.next(left: 1_000_000) == 4194)
        sizer.weigh(rowBytes: 100)
        #expect(sizer.next(left: 1_000_000) == 4194)
        #expect(sizer.next(left: 12) == 12)
        var narrow = ChunkSizer(maxRows: 500)
        narrow.weigh(rowBytes: 10)
        #expect(narrow.next(left: 1_000_000) == 500)
    }

    @Test func `the extract's SQL quotes every name from the catalog and ends in the cap`() throws {
        let table = ResolvedTable(
            schema: "my schema", name: #"odd"name"#,
            columns: [
                CatalogColumn(name: "id", typeOid: 23), CatalogColumn(name: "price", typeOid: 1700),
            ])
        let plans = table.columns.map { ColumnPlan(typeOid: $0.typeOid) }
        let sql = try extractSQL(table, plans: plans, maxRows: 500)
        #expect(
            sql
                == #"SELECT CAST("id" AS pg_catalog.int4), CAST("price" AS pg_catalog.text) FROM "my schema"."odd""name" LIMIT 500"#
        )
        let empty = ResolvedTable(schema: "s", name: "t", columns: [])
        #expect(
            try extractSQL(empty, plans: [.text], maxRows: 1)
                == #"SELECT CAST(NULL AS pg_catalog.text) FROM "s"."t" LIMIT 1"#)
    }
}

@Suite struct AppendBatchTests {
    @Test func `every column of a batch has the same length`() throws {
        let batch = try AppendBatch([.integer([1, 2]), .varchar(["a", nil])])
        #expect(batch.rowCount == 2)
        #expect(throws: DuckDBError.self) {
            try AppendBatch([.integer([1, 2]), .varchar(["a"])])
        }
    }

    @Test func `typed values go into DuckDB as they are, never as SQL`() async throws {
        let engine = try DuckDBEngine()
        _ = try await engine.run(
            "CREATE TABLE t (b BOOLEAN, i INTEGER, l BIGINT, d DOUBLE, day DATE, ts TIMESTAMP, s VARCHAR)"
        )
        let nasty = "'); DROP TABLE t; --"
        try await engine.append(
            AppendBatch([
                .boolean([true, nil]), .integer([42, nil]), .bigint([1 << 40, nil]),
                .double([2.5, nil]), .date([19_362, nil]), .timestamp([946_684_801_500_000, nil]),
                .varchar([nasty, ""]),
            ]), to: "t")
        let result = try await engine.run(
            "SELECT b, i, l, d, CAST(day AS VARCHAR) AS day, CAST(ts AS VARCHAR) AS ts, s FROM t ORDER BY i NULLS LAST"
        )
        #expect(result.rowCount == 2)
        func text(_ column: String, _ row: Int) -> String? {
            result.column(named: column)?.text(at: row)
        }
        #expect(text("b", 0) == "true")
        #expect(text("i", 0) == "42")
        #expect(text("l", 0) == String(1 << 40))
        #expect(text("d", 0) == "2.5")
        #expect(text("day", 0) == "2023-01-05")
        #expect(text("ts", 0) == "2000-01-01 00:00:01.5")
        #expect(text("s", 0) == nasty)
        #expect(text("b", 1) == nil)
        #expect(text("s", 1) == "")
        await engine.close()
    }
}
