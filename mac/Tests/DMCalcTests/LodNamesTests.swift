import Testing

@testable import DMCalc

/// Finding LOD columns in SQL again (the planner joins in every FIXED the SQL reads)
@Suite struct LodNamesTests {
    @Test func `FIXED columns are found in order of first use, once each`() {
        let sql =
            #"SELECT "$lod_0f3a9c1e5b7d2a46", "$lod_00000000deadbeef", "$lod_0f3a9c1e5b7d2a46""#
        #expect(fixedKeysIn(sql) == ["0f3a9c1e5b7d2a46", "00000000deadbeef"])
    }

    @Test func `text that looks like an LOD column is not one`() {
        #expect(fixedKeysIn(#"SELECT '"$lod_0f3a9c1e5b7d2a46"' AS "x""#).isEmpty)
        #expect(fixedKeysIn(#"SELECT 'it''s "$lod_0f3a9c1e5b7d2a46"'"#).isEmpty)
    }

    @Test func `join columns and view columns are not FIXED columns`() {
        #expect(fixedKeysIn(#"SELECT "$lod_0f3a9c1e5b7d2a46$0", "$vlod_0f3a9c1e5b7d2a46""#).isEmpty)
        #expect(readsViewLod(#"SUM("$vlod_0f3a9c1e5b7d2a46")"#))
        #expect(!readsViewLod(#"SUM("$lod_0f3a9c1e5b7d2a46")"#))
    }

    @Test func `an escaped quote stays inside its identifier`() {
        #expect(fixedKeysIn(#"SELECT "a""$lod_0f3a9c1e5b7d2a46""#).isEmpty)
    }

    @Test func `the names of a FIXED`() {
        let names = FixedNames("abc123")
        #expect(names.cte == "lod_abc123")
        #expect(names.value == #""$lod_abc123""#)
        #expect(names.dim(2) == #""$lod_abc123$2""#)
    }
}
