import Testing

@testable import DMCore

@Suite struct CivilDateTests {
    @Test func `the epoch`() {
        let epoch = CivilDate(year: 1970, month: 1, day: 1)!
        #expect(epoch.daysSinceEpoch == 0)
        #expect(CivilDate(daysSinceEpoch: 0) == epoch)
        #expect(epoch.weekday == 4)  // a Thursday
    }

    @Test(arguments: [
        (2024, 2, 29, 19_782), (2000, 1, 1, 10_957), (1969, 12, 31, -1), (1900, 3, 1, -25_508),
        (2023, 12, 30, 19_721), (1, 1, 1, -719_162), (9999, 12, 31, 2_932_896),
    ])
    func `days and civil dates convert both ways`(row: (Int, Int, Int, Int)) {
        let (year, month, day, days) = row
        let date = CivilDate(year: year, month: month, day: day)!
        #expect(date.daysSinceEpoch == days)
        #expect(CivilDate(daysSinceEpoch: days) == date)
    }

    @Test func `every day over four centuries round trips`() {
        var previous = CivilDate(daysSinceEpoch: -100_000)
        for days in -99_999...100_000 {
            let date = CivilDate(daysSinceEpoch: days)
            #expect(date.daysSinceEpoch == days)
            #expect(previous < date)
            previous = date
        }
    }

    @Test func `leap years`() {
        #expect(CivilDate.isLeapYear(2024))
        #expect(!CivilDate.isLeapYear(1900))
        #expect(CivilDate.isLeapYear(2000))
        #expect(!CivilDate.isLeapYear(2023))
        #expect(CivilDate(year: 2023, month: 2, day: 29) == nil)
        #expect(CivilDate(year: 2024, month: 2, day: 29) != nil)
    }

    @Test func `days that do not exist are refused`() {
        #expect(CivilDate(year: 2024, month: 13, day: 1) == nil)
        #expect(CivilDate(year: 2024, month: 0, day: 1) == nil)
        #expect(CivilDate(year: 2024, month: 4, day: 31) == nil)
        #expect(CivilDate(year: 2024, month: 1, day: 0) == nil)
    }

    @Test func `adding days crosses month and year ends`() {
        let date = CivilDate(year: 2023, month: 12, day: 30)!
        #expect(date.adding(days: 4) == CivilDate(year: 2024, month: 1, day: 3))
        #expect(date.adding(days: -363) == CivilDate(year: 2023, month: 1, day: 1))
        #expect(CivilDate(year: 2024, month: 2, day: 28)!.adding(days: 1).day == 29)
    }

    @Test func `adding months clamps to the last day`() {
        #expect(
            CivilDate(year: 2024, month: 1, day: 31)!.adding(months: 1)
                == CivilDate(year: 2024, month: 2, day: 29))
        #expect(
            CivilDate(year: 2023, month: 1, day: 31)!.adding(months: 1)
                == CivilDate(year: 2023, month: 2, day: 28))
        #expect(
            CivilDate(year: 2024, month: 3, day: 31)!.adding(months: -1)
                == CivilDate(year: 2024, month: 2, day: 29))
        #expect(
            CivilDate(year: 2024, month: 11, day: 15)!.adding(months: 3)
                == CivilDate(year: 2025, month: 2, day: 15))
        #expect(
            CivilDate(year: 2024, month: 1, day: 15)!.adding(months: -13)
                == CivilDate(year: 2022, month: 12, day: 15))
        #expect(
            CivilDate(year: 2024, month: 2, day: 29)!.adding(years: 1)
                == CivilDate(year: 2025, month: 2, day: 28))
    }

    @Test func `the start of a week depends on the week start`() {
        // 2024-02-29 is a Thursday
        let thursday = CivilDate(year: 2024, month: 2, day: 29)!
        #expect(thursday.weekday == 4)
        #expect(thursday.startOfWeek(weekStart: 0) == CivilDate(year: 2024, month: 2, day: 25))
        #expect(thursday.startOfWeek(weekStart: 1) == CivilDate(year: 2024, month: 2, day: 26))
        let sunday = CivilDate(year: 2024, month: 2, day: 25)!
        #expect(sunday.startOfWeek(weekStart: 1) == CivilDate(year: 2024, month: 2, day: 19))
    }

    @Test func `ISO text`() {
        #expect(CivilDate(iso: "2024-02-29") == CivilDate(year: 2024, month: 2, day: 29))
        #expect(CivilDate(iso: "2024-2-29") == nil)
        #expect(CivilDate(iso: "2023-02-29") == nil)
        #expect(CivilDate(iso: "2024-02-29T00:00:00") == nil)
        #expect(CivilDate(iso: "20x4-02-29") == nil)
        #expect(CivilDate(year: 987, month: 3, day: 4)!.iso == "0987-03-04")
    }
}
