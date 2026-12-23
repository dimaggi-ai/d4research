import Foundation

/// Only import a single, non-recurring event. Keep invitations and series in the original file.
struct CalendarDraft {
  let title: String
  let start: Date
  let end: Date
  let allDay: Bool
  let zone: TimeZone
  let location: String?
  let notes: String?
  let url: URL?

  init?(_ source: String) {
    let lines = source.replacingOccurrences(of: "\r\n", with: "\n")
      .replacingOccurrences(of: "\n ", with: "")
      .replacingOccurrences(of: "\n\t", with: "")
      .components(separatedBy: "\n")
    guard lines.filter({ $0 == "BEGIN:VEVENT" }).count == 1,
          let begin = lines.firstIndex(of: "BEGIN:VEVENT"),
          let finish = lines.firstIndex(of: "END:VEVENT"), finish > begin,
          !lines.contains(where: { $0.hasPrefix("METHOD:") && $0 != "METHOD:PUBLISH" })
    else { return nil }
    var fields: [String: (header: String, value: String)] = [:]
    for line in lines[(begin + 1)..<finish] {
      guard let colon = line.firstIndex(of: ":") else { continue }
      let header = String(line[..<colon])
      guard let name = header.split(separator: ";").first?.uppercased(),
            !["BEGIN", "RRULE", "RDATE", "EXDATE", "RECURRENCE-ID", "ATTENDEE", "DURATION"].contains(name)
      else { return nil }
      fields[name] = (header, String(line[line.index(after: colon)...]))
    }
    guard let summary = fields["SUMMARY"]?.value, !summary.isEmpty,
          fields["STATUS"]?.value != "CANCELLED",
          let from = fields["DTSTART"], let to = fields["DTEND"],
          let start = Self.date(from.header, from.value),
          let end = Self.date(to.header, to.value), end.date > start.date,
          start.allDay == end.allDay else { return nil }
    self.title = Self.unescape(summary)
    self.start = start.date
    self.end = end.date
    self.zone = start.zone
    self.allDay = start.allDay
    self.location = fields["LOCATION"].map { Self.unescape($0.value) }
    self.notes = fields["DESCRIPTION"].map { Self.unescape($0.value) }
    if let link = fields["URL"], let url = URL(string: link.value),
       let scheme = url.scheme?.lowercased(), ["https", "http"].contains(scheme) {
      self.url = url
    } else {
      self.url = nil
    }
  }

  private static func unescape(_ value: String) -> String {
    var result = ""
    var characters = value.makeIterator()
    while let character = characters.next() {
      if character == "\\", let escaped = characters.next() {
        result.append(escaped == "n" || escaped == "N" ? "\n" : escaped)
      } else {
        result.append(character)
      }
    }
    return result
  }

  private static func date(_ header: String, _ value: String)
    -> (date: Date, zone: TimeZone, allDay: Bool)? {
    let allDay = value.count == 8
    let utc = value.hasSuffix("Z")
    var zone = utc ? TimeZone.gmt : TimeZone.current
    if let tz = header.split(separator: ";").first(where: { $0.hasPrefix("TZID=") }) {
      let name = String(tz.dropFirst(5)).trimmingCharacters(in: CharacterSet(charactersIn: "\""))
      guard !utc, let namedZone = TimeZone(identifier: name) else { return nil }
      zone = namedZone
    }
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.timeZone = zone
    format.dateFormat = allDay ? "yyyyMMdd" : "yyyyMMdd'T'HHmmss" + (utc ? "'Z'" : "")
    guard let date = format.date(from: value), format.string(from: date) == value else { return nil }
    return (date, zone, allDay)
  }
}
