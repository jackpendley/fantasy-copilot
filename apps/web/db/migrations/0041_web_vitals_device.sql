-- Which kind of device a page load was on (Dec 10): the home-screen app, a phone's browser or a
-- desktop (lib/vitals.ts DEVICES), so Settings → Performance shows Jack's phone apart. Null for
-- loads stored before it was recorded.
alter table web_vitals add column device text;
