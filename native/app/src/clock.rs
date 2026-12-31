//! Dates and times on this PC.
use std::time::{SystemTime, UNIX_EPOCH};

/// milliseconds since 1970
pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Date {
    pub year: i32,
    pub month: u32,
    pub day: u32,
    /// 0 is Sunday
    pub week: u32,
    pub hour: u32,
    pub min: u32,
    pub sec: u32,
    pub ms: u32,
}
/// This moment as the PC's own clock shows it.
pub fn local(ms: i64) -> Date {
    split(ms + crate::os::zone_minutes(ms) as i64 * 60000)
}
pub fn split(ms: i64) -> Date {
    let days = ms.div_euclid(86400000);
    let t = ms.rem_euclid(86400000);
    // the calendar, from the number of days since 1970
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    Date {
        year: (yoe + era * 400 + (m <= 2) as i64) as i32,
        month: m as u32,
        day: d as u32,
        week: (days + 4).rem_euclid(7) as u32,
        hour: (t / 3600000) as u32,
        min: (t / 60000 % 60) as u32,
        sec: (t / 1000 % 60) as u32,
        ms: (t % 1000) as u32,
    }
}
pub const DAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
pub const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/// 12-hour or 24-hour, as Windows is set.
pub fn text(d: Date) -> String {
    if crate::os::clock24() {
        format!("{:02}:{:02}", d.hour, d.min)
    } else {
        format!("{}:{:02} {}", (d.hour + 11) % 12 + 1, d.min, if d.hour < 12 { "AM" } else { "PM" })
    }
}
pub fn hms(ms: i64) -> String {
    let d = local(ms);
    format!("{:02}:{:02}:{:02}", d.hour, d.min, d.sec)
}
pub fn stamp(ms: i64, sep: &str) -> String {
    let d = local(ms);
    format!("{}-{:02}-{:02} {:02}{sep}{:02}{sep}{:02}", d.year, d.month, d.day, d.hour, d.min, d.sec)
}
pub fn date_line(d: Date) -> String {
    format!("{}, {} {}", DAYS[d.week as usize], MONTHS[d.month as usize - 1], d.day)
}
#[cfg(test)]
mod tests {
    #[test]
    fn calendar() {
        let d = super::split(1_798_704_000_000 + 3_723_004);
        assert_eq!((d.year, d.month, d.day, d.hour, d.min, d.sec, d.ms), (2026, 12, 31, 9, 2, 3, 4).into_date());
        assert_eq!(d.week, 4);
        assert_eq!(super::split(951_782_400_000).day, 29);
    }
    trait D {
        fn into_date(self) -> (i32, u32, u32, u32, u32, u32, u32);
    }
    impl D for (i32, u32, u32, u32, u32, u32, u32) {
        fn into_date(self) -> Self {
            self
        }
    }
}
