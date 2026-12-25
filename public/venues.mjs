// Type-ahead for badminton venues. venues.json groups venue names by city and district:
// { "臺北市大安區": ["…"] }. Names in `closed` are not rented out, so they are listed last.
const simplify = text => text.normalize('NFKC').toLowerCase().replaceAll('台', '臺').replace(/\s+/g, '');

export function listVenues({ areas, closed = {} }) {
  return Object.entries(areas).flatMap(([area, names]) => {
    const last = new Set(closed[area]);
    return names.map(name => ({ name, area, closed: last.has(name), key: simplify(name), place: simplify(area) }));
  });
}

// Every word has to appear in the name or the area: 「大安 國小」 finds elementary schools in 大安區.
export function searchVenues(venues, text, count = 8) {
  const words = text.trim().split(/\s+/).map(simplify).filter(Boolean);
  if (!words.length) return [];
  const rank = venue => (venue.closed ? 4 : 0) + (venue.key.startsWith(words[0]) ? 0 : venue.key.includes(words[0]) ? 1 : 2);
  return venues.filter(venue => words.every(word => (venue.place + venue.key).includes(word)))
    .map(venue => [rank(venue), venue]).sort(([a], [b]) => a - b).slice(0, count).map(([, venue]) => venue);
}

// Venues this host typed before, latest first. They cover places missing from the list.
export function rememberVenue(used, name, count = 10) {
  return name ? [name, ...used.filter(item => item !== name)].slice(0, count) : used;
}
