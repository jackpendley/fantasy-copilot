-- A page load's measurements are stored once (ADR-071, Dec 10): the browser now keeps them
-- until the server says they're stored, so a report sent twice must not count twice. A load is
-- named by when it started (`at`, the browser's clock) and its page.
delete from web_vitals a
  using web_vitals b
  where a.id < b.id and a.at = b.at and a.route = b.route and a.metric = b.metric;
create unique index if not exists web_vitals_once on web_vitals (at, route, metric);
