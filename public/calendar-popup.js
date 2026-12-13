// calendar-popup.js - "Kalender Familie" (Version 38)
//
// Eigenständiges Element <ha-calendar-popup>; start-page-card.js öffnet es
// beim Antippen der Kalender-Kachel und holt sich über tileData() die Daten
// für die Kachel selbst.
//
// Ansichten (oben umschaltbar):
// - "Familie" (Standard): links großes Monatsblatt und die nächsten
//   Familienzeiten; rechts Tabelle mit allen Tagen des aktuellen und
//   nächsten Monats (scrollbar, gleich hohe Zeilen für ca. 5 Termine, bei
//   mehr wächst die Zeile), Spalten je Person, Wetter-Spalte; Termin
//   antippen = Fenster mit Details/Bearbeiten/Löschen; Termine
//   "Für: Familie" als Band über alle Spalten; Wochenfarben, Feiertage,
//   Schule/Ferien der Kinder, Dienste mit Zeitraum.
// - "Monat": zwei Monate übereinander mit Symbolen (Schule, Ferien,
//   Feiertag, frei, Familienzeit), rechts Suchfeld, Tag + "Demnächst",
//   Filter je Person. Die Suche durchsucht Titel, Notiz, Ort und Personen
//   von einem Jahr zurück bis gut ein Jahr voraus; Treffer antippen =
//   Bearbeiten/Löschen.
//
// Termine: neu anlegen und bearbeiten (auch Serien: nur dieser / dieser und
// alle folgenden; ohne Bearbeiten-Funktion des Kalenders wird neu angelegt
// und der alte Termin gelöscht), löschen, Vorlagen (allgemein und je Person,
// z.B. Kathrins Dienste mit Uhrzeit), mehrere Personen je Termin,
// Geburtstage mit Alter, Datum/Uhrzeit über eigene Auswahl-Fenster.
//
// Person(en), Geburtsdatum, Wichtigkeit und Erinnerung stehen als lesbare
// Zeilen in der Notiz, weil Home Assistant bei Google keine Farben/Tags
// setzen kann (so geht es auch am Handy):
//   Für: Kathrin, Benjamin
//   Geboren: 14.03.1946
//   Wichtigkeit: wichtig        (oder: sehr wichtig)
//   Erinnerung: Vorabend        (oder: Morgen, 1 Std. vorher)
//   Ansage: Morgen wird der gelbe Sack abgeholt.
// Ohne "Für:"-Zeile gilt ein Termin als "Allgemein". Die Erinnerung zeigt
// Home Assistant (sensor.kalender_erinnerung) als großes Fenster am Tablet
// (ha-nav-modern.js) und TV, bis jemand "Erledigt" drückt; Symbol und
// Personenfarbe dafür holt sich ha-nav-modern.js über
// customElements.get("ha-calendar-popup").lookFor(titel, fuer).
// Mit "Ansage:" (nur zusammen mit einer Erinnerung) spricht Home Assistant
// den Text einmal, wenn die Erinnerung fällig wird - auf den Lautsprechern,
// die auf der Seite Multimedia -> Durchsagen eingestellt sind.
//
// Familienzeit = alle haben frei: keine Schule, kein Dienst zwischen
// ft_from und ft_to, kein Arbeitstag laut work_days (ganztägiger "Urlaub"
// hebt ihn auf); ein Familien-Urlaub zählt immer.
//
// Stundenpläne in DEFAULT_TIMETABLES, Ferien (Semester/Sommer) in
// SCHOOL_BREAKS; Feiertage, Herbst-/Weihnachts-/Oster-/Pfingstferien und
// Zeitumstellung werden berechnet. Wetter über setup({ weather_entity }).
//
// Ressource: /local/calendar-popup.js (JavaScript-Modul).

const CALENDAR_POPUP_VERSION = "38";
console.info(`calendar-popup Version ${CALENDAR_POPUP_VERSION} geladen`);

(function () {
  if (customElements.get("ha-calendar-popup")) return;

  const DAYS = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
  const DAYS_LONG = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
  const MONTHS = ["Jänner", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
  const FREQ = { DAILY: "täglich", WEEKLY: "wöchentlich", MONTHLY: "monatlich", YEARLY: "jährlich" };
  const FEATURE_CREATE = 1,
    FEATURE_DELETE = 2,
    FEATURE_UPDATE = 4;
  // Personen/Tags mit gedämpften Farben (per setup({tags}) überschreibbar)
  const DEFAULT_TAGS = [
    { name: "Familie", color: "#D2AE62" },
    { name: "Kathrin", color: "#C9A0A8" },
    { name: "Theresa", color: "#A99BC4" },
    { name: "Luisa", color: "#86AE98" },
    { name: "Benjamin", color: "#8FA6C0" },
    { name: "Allgemein", color: "#9AA0A8" },
  ];
  const DEFAULT_PRESETS = ["Arzt", "Zahnarzt", "Friseur", "Schule", "Elternabend", "Training", "Musikschule", "Einkaufen", "Essen gehen", "Besuch", "Ausflug", "Urlaub", "Müllabfuhr", "Feier", "Jahrestag", "Weihnachten", "Silvester"];

  const WX_ICON = {
    "clear-night": "mdi:weather-night",
    cloudy: "mdi:weather-cloudy",
    exceptional: "mdi:alert-circle-outline",
    fog: "mdi:weather-fog",
    hail: "mdi:weather-hail",
    lightning: "mdi:weather-lightning",
    "lightning-rainy": "mdi:weather-lightning-rainy",
    partlycloudy: "mdi:weather-partly-cloudy",
    pouring: "mdi:weather-pouring",
    rainy: "mdi:weather-rainy",
    snowy: "mdi:weather-snowy",
    "snowy-rainy": "mdi:weather-snowy-rainy",
    sunny: "mdi:weather-sunny",
    windy: "mdi:weather-windy",
    "windy-variant": "mdi:weather-windy-variant",
  };
  const WX_TXT = {
    "clear-night": "klar", cloudy: "bewölkt", exceptional: "Unwetter", fog: "Nebel", hail: "Hagel",
    lightning: "Gewitter", "lightning-rainy": "Gewitter", partlycloudy: "teils bewölkt", pouring: "starker Regen",
    rainy: "Regen", snowy: "Schnee", "snowy-rainy": "Schneeregen", sunny: "sonnig", windy: "windig", "windy-variant": "windig",
  };
  // gedämpfte Farben je Wetterlage
  const wxColor = (c) =>
    /sunny|clear/.test(c) ? "#D2AE62" : /rain|pouring|hail/.test(c) ? "#8FA6C0" : /snow/.test(c) ? "#C8D2DC" : /lightning|exceptional/.test(c) ? "#C98A85" : "#9AA0A8";

  // Symbole nach Stichwort im Titel (erster Treffer gewinnt - Reihenfolge zählt)
  const DEFAULT_ICONS = [
    [/weihnacht|heilig\s*abend|christkind|christmas|advent/i, "mdi:pine-tree"],
    [/silvester|neujahr/i, "mdi:party-popper"],
    [/ostern|oster/i, "mdi:egg-easter"],
    [/nikolaus|krampus/i, "mdi:gift-outline"],
    [/geburtstag|birthday|🎂/i, "mdi:cake-variant"],
    [/hochzeit|jahrestag|valentin|muttertag|vatertag/i, "mdi:heart-outline"],
    [/feiertag|allerheiligen|pfingsten|fronleichnam|himmelfahrt/i, "mdi:flag-outline"],
    [/tierarzt/i, "mdi:paw"],
    [/zahnarzt|zahnspange|kieferorthop/i, "mdi:tooth-outline"],
    [/arzt|ärztin|doktor|untersuchung|impf|spital|krankenhaus|therapie/i, "mdi:stethoscope"],
    [/friseur|frisör/i, "mdi:content-cut"],
    [/eltern|schule|schul|kindergarten|kiga|hort|matura|prüfung/i, "mdi:school-outline"],
    [/musik|klavier|gitarre|geige|flöte|chor|konzert/i, "mdi:music"],
    [/tennis/i, "mdi:tennis"],
    [/fußball|fussball/i, "mdi:soccer"],
    [/schwimm/i, "mdi:swim"],
    [/\bski|snowboard|langlauf/i, "mdi:ski"],
    [/reit|pferd/i, "mdi:horse-variant"],
    [/ballett|tanz/i, "mdi:human-female-dance"],
    [/training|turnen|sport|fitness|yoga|\blauf/i, "mdi:run"],
    [/urlaub|ferien|reise/i, "mdi:beach"],
    [/flug|flughafen/i, "mdi:airplane"],
    [/müll|gelber sack|altpapier|altstoff/i, "mdi:trash-can-outline"],
    [/werkstatt|pickerl|reifen|autoservice/i, "mdi:car-wrench"],
    [/einkauf|shopping|markt/i, "mdi:cart-outline"],
    [/\bessen|restaurant|brunch|frühstück|grill/i, "mdi:silverware-fork-knife"],
    [/kino|film/i, "mdi:movie-open-outline"],
    [/theater|oper/i, "mdi:drama-masks"],
    [/ausflug|wander/i, "mdi:hiking"],
    [/feier|party|\bfest/i, "mdi:party-popper"],
    [/besuch|gäste|treffen/i, "mdi:account-group-outline"],
    [/handwerker|reparatur/i, "mdi:hammer-wrench"],
    [/arbeit|büro|meeting|besprechung/i, "mdi:briefcase-outline"],
    [/^\s*ND\s*$|nachtdienst/i, "mdi:weather-night"],
    [/^\s*\d{1,2}er\s*$|dienst/i, "mdi:briefcase-clock-outline"],
  ];
  // Vorlagen je Person. Uhrzeiten optional: { title: "6er", from: "06:00", to: "14:30" }
  // - ohne Uhrzeiten wird der Termin ganztägig eingetragen.
  const DEFAULT_PERSON_PRESETS = [
    {
      label: "Dienst",
      tag: "Kathrin",
      items: [
        { title: "6er", from: "07:00", to: "13:00" },
        { title: "8er", from: "07:00", to: "15:00" },
        { title: "9er", from: "07:00", to: "16:00" },
        { title: "10er", from: "07:00", to: "17:00" },
        { title: "12er", from: "07:00", to: "19:00" },
        { title: "ND", from: "19:00", to: "07:00" }, // endet am nächsten Morgen
      ],
    },
  ];
  // Wochenfarben (wie der Wandkalender, gedämpft) - je Kalenderwoche reihum
  const WEEK_COLORS = ["#B9A0AC", "#98A9BC", "#BDA58F", "#A69FBA", "#9BB1AD", "#B9AE8C"];
  const HOLIDAY_COLOR = "#D08A85"; // Sonn-/Feiertag-Zahl
  // Wichtigkeit (gedämpft: Bernstein / Rot)
  const PRIO = {
    1: { label: "wichtig", color: "#D8A657", icon: "mdi:alert-circle-outline" },
    2: { label: "sehr wichtig", color: "#D9837D", icon: "mdi:alert" },
  };
  // Erinnerung am Tablet/TV (Zeile "Erinnerung: ..." in der Notiz)
  const REMIND = {
    vorabend: { label: "Vorabend", seg: "Vorabend 18:00" },
    morgen: { label: "Morgen", seg: "Morgen 07:00" },
    stunde: { label: "1 Std. vorher", seg: "1 Std. vorher" },
  };
  const REMIND_ICON = "mdi:bell-outline";
  const remindOf = (txt) => (/vorabend/i.test(txt) ? "vorabend" : /morgen/i.test(txt) ? "morgen" : /st(un)?d/i.test(txt) ? "stunde" : "");
  let lastOpts = null; // Einstellungen der Kalender-Kachel (für lookFor)
  const FT_COLOR = "#D2AE62"; // Familienzeit (wie der Tag "Familie")
  const FT_ICON = "mdi:home-heart";

  // ---------- Stundenpläne ----------
  // je Kind: Stunden (Beginn/Ende) und je Wochentag (1 = Mo ... 5 = Fr) die
  // Fächer in Stunden-Reihenfolge ("" = frei). Lehrer entweder je Fach in
  // "teachers" oder direkt je Stunde hinter dem Fach: "E Lugger".
  const DEFAULT_TIMETABLES = [
    {
      person: "Luisa",
      title: "1A",
      periods: [
        ["08:00", "08:50"], ["08:55", "09:45"], ["09:50", "10:40"], ["11:00", "11:50"], ["11:55", "12:45"],
        ["12:50", "13:40"], ["13:45", "14:35"], ["14:40", "15:30"], ["15:35", "16:25"], ["16:30", "17:20"],
      ],
      days: {
        1: ["GW", "D", "E", "BSP", "BSP", "", "PSL", "ME", "R"],
        2: ["KUG", "E", "M", "TEX/TEC", "TEX/TEC"],
        3: ["D", "M", "E", "ME", "R"],
        4: ["M", "D", "BUB", "E", "BSP", "", "Lesen", "GW", "GSP"],
        5: ["D", "DG", "KUG", "M", "BUB"],
      },
      teachers: {
        M: "Fleiss / Lanzer",
        D: "Hohenberger / Langegger",
        E: "Lugger / Schörghofer",
        KUG: "Bürgler",
        BSP: "Thurner / Bindeberger",
        BUB: "Milosevic",
        DG: "Hofer / Sommeregger",
        GSP: "Knippitsch",
        GW: "Neuber",
        Lesen: "Knippitsch",
        ME: "Fleiss",
        PSL: "Fleiss",
        R: "Fleiss",
        "TEX/TEC": "Lugger / Schwarzenbacher",
      },
    },
    {
      person: "Theresa",
      title: "4B",
      periods: [
        ["08:00", "08:50"], ["08:55", "09:45"], ["09:50", "10:40"], ["11:00", "11:50"], ["11:55", "12:45"],
        ["12:50", "13:40"], ["13:45", "14:35"], ["14:40", "15:30"], ["15:35", "16:25"],
      ],
      days: {
        1: ["E Lugger", "BSP Gru / Resl", "M Lanzer", "D Steger", "BUB Hoh", "", "ME Hofer", "R Höring", "DG Lan"],
        2: ["D Steger", "PH Lanze", "E Lugger", "GSP Thie", "M Lanzer"],
        3: ["M Lanzer", "D Steger", "BUB Hoh", "BSP Schö", "BSP Bind"],
        4: ["E Lugger", "TE Sch / Buk", "TE Sch / Buk", "PH Lanze", "GW Bind", "", "KUG Bürgler", "KUG Bürgler", "R Höring"],
        5: ["GSP Thie", "E Lugger", "M Lanzer", "D Steger", "BO Lindebner"],
      },
    },
  ];
  // "E Lugger" -> { s: "E", t: "Lugger" }; ohne Lehrer aus tt.teachers
  const lesson = (tt, x) => {
    if (!x) return null;
    const i = x.indexOf(" ");
    const s = i < 0 ? x : x.slice(0, i);
    const t = i < 0 ? (tt.teachers && tt.teachers[s]) || "" : x.slice(i + 1).trim();
    return { s, t };
  };
  // Langnamen der Fächer (Abkürzungen ohne Eintrag werden so angezeigt)
  const SUBJECTS = {
    D: "Deutsch", E: "Englisch", M: "Mathematik", GW: "Geografie", BSP: "Bewegung & Sport", KUG: "Kunst & Gestaltung",
    "TEX/TEC": "Technik & Design", ME: "Musik", R: "Religion", BUB: "Biologie", DG: "Digitale Grundbildung", Lesen: "Lesen",
    GSP: "Geschichte", PSL: "Soziales Lernen", PH: "Physik", BO: "Berufsorientierung", TE: "Technik & Design", GWB: "Geografie",
  };
  // feste, aufeinander abgestimmte Fächerfarben (gedämpft)
  const SUBJ_COLORS = {
    D: "#8FA6C0", E: "#D29A6A", M: "#7FB3AE", GW: "#9DB58A", GWB: "#9DB58A", BUB: "#86AE98", PH: "#7FA3C8",
    GSP: "#B8A58A", KUG: "#A99BC4", "TEX/TEC": "#9AA8B8", TE: "#9AA8B8", ME: "#C9A0A8", BSP: "#C78F8F",
    R: "#CDB46A", DG: "#8F9FC9", PSL: "#B9A0AC", Lesen: "#A8B88F", BO: "#B0A08F",
  };
  // Symbole je Fach (Stundenplan)
  const SUBJ_ICONS = {
    D: "mdi:book-open-variant", E: "mdi:translate", M: "mdi:calculator-variant", GW: "mdi:earth", GWB: "mdi:earth",
    BUB: "mdi:leaf", PH: "mdi:atom", GSP: "mdi:pillar", KUG: "mdi:palette", "TEX/TEC": "mdi:hammer-screwdriver",
    TE: "mdi:hammer-screwdriver", ME: "mdi:music", BSP: "mdi:run-fast", R: "mdi:candle", DG: "mdi:laptop",
    PSL: "mdi:account-heart-outline", Lesen: "mdi:book-open-page-variant", BO: "mdi:compass-outline",
  };
  const SUBJECT_COLORS = ["#8FA6C0", "#C9A0A8", "#86AE98", "#D2AE62", "#A99BC4", "#7FB3AE", "#D29A6A", "#B8A58A", "#9AA8B8"];
  const subjColor = (s) => {
    let h = 0;
    for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return SUBJECT_COLORS[h % SUBJECT_COLORS.length];
  };

  // ---------- Feiertage / Ferien Österreich ----------
  const easter = (y) => {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(y, mo - 1, da);
  };
  const lastSunday = (y, m) => {
    const d = new Date(y, m + 1, 0);
    return new Date(y, m, d.getDate() - d.getDay());
  };
  const _hol = {};
  // Feiertage (rot) und Hinweise (nur Text) eines Jahres
  const holidays = (y) => {
    if (_hol[y]) return _hol[y];
    const E = easter(y);
    const red = {}, note = {};
    const fix = (m, d, n) => (red[ymd(new Date(y, m - 1, d))] = n);
    fix(1, 1, "Neujahr"); fix(1, 6, "Hl. Drei Könige"); fix(5, 1, "Staatsfeiertag"); fix(8, 15, "Mariä Himmelfahrt");
    fix(10, 26, "Nationalfeiertag"); fix(11, 1, "Allerheiligen"); fix(12, 8, "Mariä Empfängnis"); fix(12, 25, "Christtag"); fix(12, 26, "Stefanitag");
    red[ymd(E)] = "Ostersonntag";
    red[ymd(addDays(E, 1))] = "Ostermontag";
    red[ymd(addDays(E, 39))] = "Christi Himmelfahrt";
    red[ymd(addDays(E, 49))] = "Pfingstsonntag";
    red[ymd(addDays(E, 50))] = "Pfingstmontag";
    red[ymd(addDays(E, 60))] = "Fronleichnam";
    note[ymd(new Date(y, 11, 24))] = "Heiliger Abend";
    note[ymd(new Date(y, 11, 31))] = "Silvester";
    note[ymd(lastSunday(y, 2))] = "Uhr +1 Std. (Sommerzeit)";
    note[ymd(lastSunday(y, 9))] = "Uhr −1 Std. (Winterzeit)";
    return (_hol[y] = { red, note });
  };
  // bundesweit einheitliche Schulferien (Herbst, Weihnachten, Ostern, Pfingsten);
  // Semester- und Sommerferien je Bundesland in SCHOOL_BREAKS eintragen
  const SCHOOL_BREAKS = [
    // Salzburg, Schuljahr 2026/27 (Quelle: oesterreich.gv.at)
    { from: "2027-02-15", to: "2027-02-20", name: "Semesterferien" },
    { from: "2027-07-10", to: "2027-09-12", name: "Sommerferien" },
  ];
  const schoolBreak = (d) => {
    const y = d.getFullYear(), k = ymd(d);
    const E = easter(y);
    const ranges = [
      [new Date(y, 9, 27), new Date(y, 9, 31), "Herbstferien"],
      [new Date(y, 11, 24), new Date(y + 1, 0, 6), "Weihnachtsferien"],
      [new Date(y - 1, 11, 24), new Date(y, 0, 6), "Weihnachtsferien"],
      [addDays(E, -8), addDays(E, 1), "Osterferien"],
      [addDays(E, 48), addDays(E, 50), "Pfingstferien"],
    ];
    for (const [a, b, n] of ranges) if (k >= ymd(a) && k <= ymd(b)) return n;
    for (const r of SCHOOL_BREAKS) if (k >= r.from && k <= r.to) return r.name;
    return null;
  };

  const DEFAULT_COLUMNS = ["Kathrin", "Benjamin", "Theresa", "Luisa", "Allgemein"];

  // Kalenderwoche nach ISO 8601 (in Österreich üblich)
  const isoWeek = (d) => {
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const day = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - day);
    const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return Math.ceil(((t - y0) / 86400000 + 1) / 7);
  };
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseYmd = (s) => {
    const [y, m, d] = s.split("-").map(Number);
    return new Date(y, m - 1, d);
  };
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const esc = (t) => String(t == null ? "" : t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  // "So, 11. Oktober 2026"
  const dateLong = (s, withDay = true) => {
    if (!s) return "–";
    const d = parseYmd(s);
    return `${withDay ? DAYS[d.getDay()] + ", " : ""}${d.getDate()}. ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  };
  // lokale Zeit mit Zeitzonen-Versatz: 2026-10-11T18:30:00+02:00
  const isoLocal = (dateStr, timeStr) => {
    const d = new Date(`${dateStr}T${timeStr}:00`);
    const off = -d.getTimezoneOffset();
    const sign = off >= 0 ? "+" : "-";
    return `${dateStr}T${timeStr}:00${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  };

  class HaCalendarPopup extends HTMLElement {
    setup(opts) {
      this._o = Object.assign(
        {
          entity: null,
          weather_entity: null,
          title: "Kalender Familie",
          onChange: null,
          tags: DEFAULT_TAGS,
          title_presets: DEFAULT_PRESETS,
          person_presets: DEFAULT_PERSON_PRESETS,
          timetables: DEFAULT_TIMETABLES,
          week_colors: WEEK_COLORS,
          // Arbeitstage je Person (1 = Mo ... 5 = Fr) für die Familienzeit;
          // ein ganztägiger Termin "Urlaub" für die Person hebt das auf
          work_days: { Benjamin: [1, 2, 3, 4, 5] },
          ft_from: "08:00", // Dienste in diesem Zeitfenster belegen den Tag
          ft_to: "20:00",
          week_alpha: 0.08, // Deckkraft der Wochenfarbe (0.05 = kaum, 0.15 = deutlich)
          columns: DEFAULT_COLUMNS, // Spalten der Ansicht "Familie" (letzte = Sammelspalte)
          shared_tag: "Familie", // läuft als Band über alle Spalten
          icons: [], // zusätzliche Symbole: [{ match: "fasching", icon: "mdi:drama-masks" }]
          month_list_width: 640, // Monatsansicht: Breite der Spalte rechts (Tag + Demnächst)
          row_height: 250, // Höhe einer Tageszeile in der Familien-Tabelle (ca. 5 Termine), wächst bei mehr
          view: "family", // Standard-Ansicht: "family" oder "month"
          text_color: "#e4e6eb",
          muted_color: "#9aa0a8",
          accent_color: "#8FA6C0",
          today_color: "#9DBF7E", // heute: gedämpftes Hellgrün
          bg: "rgba(24,26,30,0.78)", // halbdurchsichtig
          blur: 14,
        },
        opts || {}
      );
      lastOpts = this._o;
      this._offset = 0;
      this._sel = ymd(new Date());
      this._events = [];
      this._form = null;
      this._picker = null;
      this._detail = null;
      this._confirm = null;
      this._filter = null; // null = alle
      this._icons = (this._o.icons || []).map((x) => [new RegExp(x.match, "i"), x.icon]).concat(DEFAULT_ICONS);
      this._view = this._o.view;
      this._cell = null;
      this._scrollTo = null;
      this._wx = null; // { "2026-10-11": {condition, hi, lo, rain, prob} }
      this._wxOpen = false;
      this._wxAt = 0;
    }

    set hass(h) {
      this._hass = h;
    }
    _supports(f) {
      const s = this._hass && this._hass.states[this._o.entity];
      return !!(s && Number(s.attributes.supported_features) & f);
    }
    _tag(name) {
      return this._o.tags.find((t) => t.name === name) || this._o.tags[this._o.tags.length - 1];
    }

    open() {
      if (!this._o) return;
      this._offset = 0;
      this._sel = ymd(new Date());
      this._form = null;
      this._picker = null;
      this._detail = null;
      this._wxOpen = false;
      this._view = this._o.view;
      this._cell = null;
      this._scrollTo = ymd(new Date());
      this._miniM = null;
      this._tt = null;
      this._evModal = null;
      this._q = "";
      this._searchAll = null;
      this.style.display = "block";
      // jede Minute auffrischen, damit vorbei gegangene Termine verschwinden
      clearInterval(this._tick);
      this._tick = setInterval(() => {
        if (this.style.display === "none" || !this.isConnected) return clearInterval(this._tick);
        if (!this._form && !this._picker && this._view === "family") this._render();
      }, 60000);
      this._render();
      this._load();
      this._loadWeather();
    }
    close() {
      clearInterval(this._tick);
      this.style.display = "none";
      this._form = null;
      this._picker = null;
    }

    // ---------- Daten ----------
    _range() {
      const now = new Date();
      const a = new Date(now.getFullYear(), now.getMonth() + this._offset, 1);
      const b = new Date(now.getFullYear(), now.getMonth() + this._offset + 2, 1);
      return { start: addDays(a, -7), end: addDays(b, 45) };
    }
    async _load() {
      if (!this._hass) return;
      const { start, end } = this._range();
      const req = (this._req = (this._req || 0) + 1);
      this._loading = true;
      try {
        const res = await this._hass.callApi("GET", `calendars/${this._o.entity}?start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}`);
        if (req !== this._req) return;
        this._events = (res || [])
          .map((e) => this._norm(e))
          .filter(Boolean)
          .sort((x, y) => x.s - y.s || (y.allDay ? 1 : 0) - (x.allDay ? 1 : 0));
        this._error = null;
        this._searchAll = null; // Suche nach Änderungen neu laden
      } catch (err) {
        if (req !== this._req) return;
        this._error = (err && err.body && err.body.message) || (err && err.message) || "Kalender konnte nicht geladen werden";
      }
      this._loading = false;
      this._render();
    }
    // Tagesvorhersage holen (höchstens alle 30 Minuten neu)
    async _loadWeather() {
      const ent = this._o.weather_entity;
      if (!this._hass || !ent || !this._hass.states[ent]) return;
      if (this._wx && Date.now() - this._wxAt < 30 * 60000) return;
      let list = null;
      try {
        const r = await this._hass.callWS({
          type: "call_service",
          domain: "weather",
          service: "get_forecasts",
          service_data: { type: "daily" },
          target: { entity_id: ent },
          return_response: true,
        });
        const resp = (r && (r.response || r)) || {};
        list = resp[ent] && resp[ent].forecast;
      } catch (err) {
        list = null;
      }
      if (!list) list = this._hass.states[ent].attributes.forecast || null; // ältere Integrationen
      if (!list || !list.length) return;
      const wx = {};
      list.forEach((f) => {
        if (!f.datetime) return;
        const k = ymd(new Date(f.datetime));
        if (wx[k]) return;
        wx[k] = {
          condition: f.condition || "",
          hi: f.temperature != null ? Math.round(f.temperature) : null,
          lo: f.templow != null ? Math.round(f.templow) : null,
          rain: f.precipitation != null ? Number(f.precipitation) : null,
          prob: f.precipitation_probability != null ? Math.round(f.precipitation_probability) : null,
          wind: f.wind_speed != null ? Math.round(f.wind_speed) : null,
        };
      });
      this._wx = wx;
      this._wxAt = Date.now();
      this._render();
    }
    _wxDays() {
      if (!this._wx) return [];
      const t = new Date();
      const out = [];
      for (let i = 0; i < 7; i++) {
        const k = ymd(addDays(t, i));
        if (this._wx[k]) out.push({ k, d: addDays(t, i), ...this._wx[k] });
      }
      return out;
    }
    _wxStripHtml() {
      const o = this._o;
      const days = this._wxDays();
      const unit = (this._hass.states[o.weather_entity] && this._hass.states[o.weather_entity].attributes.precipitation_unit) || "mm";
      const today = ymd(new Date());
      const tom = ymd(addDays(new Date(), 1));
      const cols = days
        .map((w) => {
          const c = wxColor(w.condition);
          const name = w.k === today ? "Heute" : w.k === tom ? "Morgen" : DAYS_LONG[w.d.getDay()];
          return `<div class="hcp_wxd ${w.k === this._sel ? "sel" : ""}" data-day="${w.k}">
            <div style="font-size:22px;font-weight:600;">${name}</div>
            <div style="font-size:18px;color:${o.muted_color};">${w.d.getDate()}. ${MONTHS[w.d.getMonth()]}</div>
            <ha-icon icon="${WX_ICON[w.condition] || "mdi:weather-cloudy"}" style="--mdc-icon-size:58px;color:${c};margin:6px 0 2px 0;"></ha-icon>
            <div style="font-size:18px;color:${o.muted_color};">${esc(WX_TXT[w.condition] || w.condition)}</div>
            <div style="font-size:28px;font-weight:600;margin-top:4px;font-variant-numeric:tabular-nums;">${w.hi != null ? w.hi + "°" : "–"}<span style="color:${o.muted_color};font-weight:400;font-size:22px;"> / ${w.lo != null ? w.lo + "°" : "–"}</span></div>
            <div style="font-size:18px;color:${o.muted_color};margin-top:2px;"><ha-icon icon="mdi:water-outline" style="--mdc-icon-size:18px;vertical-align:-3px;"></ha-icon> ${w.rain != null ? String(Math.round(w.rain * 10) / 10).replace(".", ",") + " " + esc(unit) : "–"}${w.prob != null ? ` · ${w.prob} %` : ""}</div>
          </div>`;
        })
        .join("");
      return `<div style="display:grid;grid-template-columns:repeat(${Math.max(days.length, 1)},1fr);gap:12px;margin-bottom:18px;">${cols || `<div style="font-size:22px;color:${o.muted_color};padding:12px;">Keine Vorhersage verfügbar.</div>`}</div>`;
    }

    _norm(e) {
      const st = e.start || {},
        en = e.end || {};
      const sRaw = typeof st === "string" ? st : st.dateTime || st.date;
      const eRaw = typeof en === "string" ? en : en.dateTime || en.date;
      if (!sRaw) return null;
      const allDay = !String(sRaw).includes("T");
      const s = allDay ? parseYmd(sRaw.slice(0, 10)) : new Date(sRaw);
      const eD = eRaw ? (allDay ? parseYmd(eRaw.slice(0, 10)) : new Date(eRaw)) : allDay ? addDays(s, 1) : s;
      // Google liefert in der Google-App bearbeitete Notizen teils als HTML
      const desc = String(e.description || "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div)>/gi, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&");
      const tagM = desc.match(/(?:^|\n)\s*Für:\s*([^\n]+)/i);
      const bornM = desc.match(/(?:^|\n)\s*Geboren:\s*(\d{1,2})\.(\d{1,2})\.(\d{4})/i);
      const birthday = /geburtstag|birthday|🎂/i.test(e.summary || "");
      let age = null;
      if (birthday && bornM) age = s.getFullYear() - Number(bornM[3]);
      // Notiz ohne die Steuerzeilen anzeigen
      const tags = tagM
        ? tagM[1]
            .split(/\s*(?:,|;|\+|&|\bund\b)\s*/i)
            .map((x) => x.trim())
            .filter(Boolean)
        : [];
      if (!tags.length) tags.push("Allgemein");
      const prioM = desc.match(/(?:^|\n)\s*Wichtigkeit:\s*([^\n]+)/i);
      const prio = prioM ? (/sehr/i.test(prioM[1]) ? 2 : 1) : 0;
      const remM = desc.match(/(?:^|\n)\s*Erinnerung:\s*([^\n]+)/i);
      const remind = remM ? remindOf(remM[1]) : "";
      const ansM = desc.match(/(?:^|\n)\s*Ansage:\s*([^\n]+)/i);
      const ansage = remind && ansM ? ansM[1].trim() : "";
      const note = desc
        .split("\n")
        .filter((l) => !/^\s*(Für|Geboren|Wichtigkeit|Erinnerung|Ansage):/i.test(l))
        .join("\n")
        .trim();
      return {
        summary: e.summary || "Termin",
        note,
        location: e.location || "",
        uid: e.uid || null,
        recurrence_id: e.recurrence_id || null,
        rrule: e.rrule || null,
        allDay,
        s,
        e: eD,
        birthday,
        age: age != null && age >= 0 && age < 130 ? age : null,
        tags,
        tag: tags[0],
        prio,
        remind,
        ansage,
        born: bornM ? `${bornM[3]}-${pad(bornM[2])}-${pad(bornM[1])}` : null,
      };
    }
    // Schultag eines Kindes: { from, to, lessons } oder null (Wochenende/Feiertag/Ferien)
    _school(tt, d) {
      const dow = d.getDay();
      const lessons = tt.days[dow];
      if (!lessons || holidays(d.getFullYear()).red[ymd(d)] || schoolBreak(d)) return null;
      let a = -1, b = -1;
      lessons.forEach((x, i) => {
        if (x) {
          if (a < 0) a = i;
          b = i;
        }
      });
      if (a < 0) return null;
      const t = (x) => x.replace(/^0/, "");
      return { from: t(tt.periods[a][0]), to: t(tt.periods[b][1]), lessons };
    }
    // "Luisa · Schule 8:00–15:30" unter der Tagesüberschrift (links)
    _schoolLines(d, isToday) {
      const o = this._o;
      const now = new Date();
      const nowHm = hm(now);
      return (o.timetables || [])
        .map((tt, ti) => {
          const sch = this._school(tt, d);
          const c = this._tag(tt.person).color;
          if (!sch) {
            const b = schoolBreak(d);
            return b ? `<div style="display:flex;align-items:center;gap:10px;font-size:20px;color:${o.muted_color};padding:6px 4px;"><ha-icon icon="mdi:beach" style="--mdc-icon-size:24px;color:${c};"></ha-icon>${esc(tt.person)} · ${esc(b)}</div>` : "";
          }
          let extra = "";
          if (isToday) {
            const idx = tt.periods.findIndex((p, i) => sch.lessons[i] && nowHm >= p[0] && nowHm < p[1]);
            const endHm = tt.periods[sch.lessons.reduce((a, x, i) => (x ? i : a), 0)][1];
            if (idx >= 0) {
              const L = lesson(tt, sch.lessons[idx]);
              extra = ` · jetzt <ha-icon icon="${SUBJ_ICONS[L.s] || "mdi:school-outline"}" style="--mdc-icon-size:20px;vertical-align:-3px;color:${SUBJ_COLORS[L.s] || subjColor(L.s)};"></ha-icon> ${esc(SUBJECTS[L.s] || L.s)}${L.t ? ` (${esc(L.t)})` : ""}`;
            }
            else if (nowHm >= endHm) extra = " · aus";
          }
          return `<div data-tt="${ti}|${d.getDay()}" style="display:flex;align-items:center;gap:10px;font-size:20px;color:${o.muted_color};padding:6px 4px;cursor:pointer;">
            <ha-icon icon="mdi:school-outline" style="--mdc-icon-size:24px;color:${c};"></ha-icon>${esc(tt.person)} · Schule ${sch.from}–${sch.to}${extra}
          </div>`;
        })
        .join("");
    }

    // Stundenplan-Fenster (Wochenplan wie das Blatt an der Wand)
    _ttHtml() {
      const o = this._o;
      const tts = o.timetables;
      const ti = Math.min(this._tt.i, tts.length - 1);
      const tt = tts[ti];
      const pc = this._tag(tt.person).color;
      const now = new Date();
      const nowHm = hm(now);
      const todayDow = now.getDay();
      const todaySchool = !!this._school(tt, now);
      const brk = schoolBreak(now);
      const toMin = (x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3));
      const strip0 = (x) => x.replace(/^0/, "");
      const nP = Math.max(...Object.values(tt.days).map((l) => l.reduce((a, x, i) => (x ? i + 1 : a), 0)));
      const DN = ["", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag"];

      // Zeilen: Stunden, dazwischen Pausen (> 10 min) als schmale Zeile;
      // Stunden, in denen an keinem Tag Unterricht ist = Mittagspause (schmal)
      const rowsDef = []; // { kind: "p"|"gap", i, h }
      const rowOf = {};
      for (let i = 0; i < nP; i++) {
        const empty = [1, 2, 3, 4, 5].every((dw) => !(tt.days[dw] || [])[i]);
        rowOf[i] = rowsDef.length + 2; // +1 Kopfzeile, Grid zählt ab 1
        rowsDef.push({ kind: empty ? "lunch" : "p", i });
        const next = tt.periods[i + 1];
        if (next && i < nP - 1) {
          const gap = toMin(next[0]) - toMin(tt.periods[i][1]);
          if (gap > 10) rowsDef.push({ kind: "gap", gap });
        }
      }
      const tmpl = ["64px"].concat(rowsDef.map((r) => (r.kind === "p" ? "minmax(0,1fr)" : r.kind === "lunch" ? "40px" : "26px"))).join(" ");
      const items = [];
      // Kopfzeile
      items.push(`<div style="grid-row:1;grid-column:1;"></div>`);
      for (let dw = 1; dw <= 5; dw++) {
        const isT = dw === todayDow && todaySchool;
        const isS = dw === this._tt.dow && !isT;
        items.push(`<div style="grid-row:1;grid-column:${dw + 1};display:flex;align-items:center;justify-content:center;gap:10px;border-radius:14px;font-size:26px;font-weight:600;${isT ? `background:${this._rgba(o.today_color, 0.22)};color:${o.text_color};` : isS ? "background:rgba(255,255,255,0.07);" : `color:${o.muted_color};`}">${DN[dw]}${isT ? `<span style="font-size:16px;font-weight:600;background:${o.today_color};color:#1c1c1c;border-radius:999px;padding:2px 10px;">heute</span>` : ""}</div>`);
      }
      // heutige Spalte dezent hinterlegen
      if (todaySchool && todayDow >= 1 && todayDow <= 5) items.push(`<div style="grid-row:2 / -1;grid-column:${todayDow + 1};background:${this._rgba(o.today_color, 0.06)};border-radius:16px;"></div>`);
      // Zeitspalte + Pausen
      rowsDef.forEach((r, ri) => {
        const gr = ri + 2;
        if (r.kind === "gap") {
          items.push(`<div style="grid-row:${gr};grid-column:1 / -1;display:flex;align-items:center;gap:14px;font-size:15px;color:${o.muted_color};padding:0 8px;"><span style="flex:0 0 auto;">Pause ${r.gap} min</span><span style="flex:1;border-top:1px dashed rgba(255,255,255,0.14);"></span></div>`);
          return;
        }
        const p = tt.periods[r.i];
        const isNow = todaySchool && nowHm >= p[0] && nowHm < p[1];
        if (r.kind === "lunch") {
          items.push(`<div style="grid-row:${gr};grid-column:1 / -1;display:flex;align-items:center;gap:14px;font-size:17px;color:${o.muted_color};padding:0 8px;"><span style="flex:0 0 auto;width:150px;font-variant-numeric:tabular-nums;">${strip0(p[0])} – ${strip0(p[1])}</span><ha-icon icon="mdi:silverware-fork-knife" style="--mdc-icon-size:18px;"></ha-icon><span>Mittagspause</span><span style="flex:1;border-top:1px dashed rgba(255,255,255,0.14);"></span></div>`);
          return;
        }
        items.push(`<div style="grid-row:${gr};grid-column:1;display:flex;align-items:center;gap:14px;padding:0 6px;">
          <span style="width:40px;height:40px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:20px;font-weight:700;flex:0 0 auto;${isNow ? `background:${o.today_color};color:#1c1c1c;` : "background:rgba(255,255,255,0.08);"}">${r.i + 1}</span>
          <span style="display:flex;flex-direction:column;line-height:1.25;font-variant-numeric:tabular-nums;"><span style="font-size:20px;font-weight:600;${isNow ? `color:${o.today_color};` : ""}">${strip0(p[0])}</span><span style="font-size:17px;color:${o.muted_color};">${strip0(p[1])}</span></span>
        </div>`);
      });
      // Stunden je Tag, Doppelstunden zusammengefasst
      for (let dw = 1; dw <= 5; dw++) {
        const day = tt.days[dw] || [];
        const isT = dw === todayDow && todaySchool;
        for (let i = 0; i < nP; i++) {
          const raw = day[i];
          if (!raw) continue;
          let n = 1;
          while (i + n < nP && day[i + n] === raw) n++;
          const L = lesson(tt, raw);
          const c = SUBJ_COLORS[L.s] || subjColor(L.s);
          const from = tt.periods[i][0], to = tt.periods[i + n - 1][1];
          const cur = isT && nowHm >= from && nowHm < to;
          const r0 = rowOf[i], r1 = rowOf[i + n - 1] + 1;
          items.push(`<div style="grid-row:${r0} / ${r1};grid-column:${dw + 1};position:relative;z-index:1;display:flex;flex-direction:column;justify-content:center;gap:4px;min-height:0;overflow:hidden;
              background:linear-gradient(135deg, ${this._rgba(c, 0.24)}, ${this._rgba(c, 0.12)});border:1px solid ${this._rgba(c, 0.35)};border-left:6px solid ${c};border-radius:14px;padding:8px 16px;${cur ? `box-shadow:0 0 0 3px ${o.today_color};` : ""}">
            <div style="display:flex;align-items:center;gap:12px;">
              <ha-icon icon="${SUBJ_ICONS[L.s] || "mdi:school-outline"}" style="--mdc-icon-size:30px;color:${c};flex:0 0 auto;"></ha-icon>
              <span style="font-size:30px;font-weight:700;color:${this._light(c, 0.45)};letter-spacing:.3px;">${esc(L.s)}</span>
              <span style="font-size:18px;color:${o.text_color};opacity:.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;">${esc(SUBJECTS[L.s] || "")}</span>
              ${cur ? `<span style="font-size:15px;font-weight:700;background:${o.today_color};color:#1c1c1c;border-radius:999px;padding:2px 10px;">jetzt</span>` : n > 1 ? `<span style="font-size:15px;color:${o.muted_color};border:1px solid rgba(255,255,255,0.18);border-radius:999px;padding:1px 9px;">${n} Std.</span>` : ""}
            </div>
            ${L.t ? `<div style="font-size:18px;color:${o.muted_color};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"><ha-icon icon="mdi:account-outline" style="--mdc-icon-size:18px;vertical-align:-3px;"></ha-icon> ${esc(L.t)}</div>` : ""}
          </div>`);
          i += n - 1;
        }
      }
      const tabs = `<span class="hcp_seg">${tts.map((t, i) => `<button class="${i === ti ? "on" : ""}" data-tti="${i}"><span class="hcp_dot" style="background:${this._tag(t.person).color};"></span>${esc(t.person)}</button>`).join("")}</span>`;
      const sch = this._school(tt, now);
      return `<div class="hcp_pk" data-k="ttbg"><div class="hcp_pkbox" style="width:2480px;height:1480px;max-width:96%;max-height:95%;box-sizing:border-box;display:flex;flex-direction:column;padding:28px 36px;background:rgba(30,33,38,0.98);">
        <div style="display:flex;align-items:center;gap:18px;margin-bottom:18px;">
          <span style="width:56px;height:56px;border-radius:16px;display:inline-flex;align-items:center;justify-content:center;background:${this._rgba(pc, 0.25)};"><ha-icon icon="mdi:school-outline" style="--mdc-icon-size:34px;color:${pc};"></ha-icon></span>
          <span style="display:flex;flex-direction:column;line-height:1.2;">
            <span style="font-size:34px;font-weight:600;">Stundenplan ${esc(tt.person)}</span>
            <span style="font-size:20px;color:${o.muted_color};">${tt.title ? `Klasse ${esc(tt.title)}` : ""}${sch ? ` · heute ${sch.from}–${sch.to}` : brk ? ` · ${esc(brk)}` : ""}</span>
          </span>
          <span style="flex:1;"></span>
          ${tabs}
          <span data-k="ttclose" style="cursor:pointer;display:inline-flex;margin-left:12px;"><ha-icon icon="mdi:close" style="--mdc-icon-size:44px;color:${o.muted_color};"></ha-icon></span>
        </div>
        <div style="flex:1;min-height:0;display:grid;grid-template-columns:150px repeat(5, minmax(0,1fr));grid-template-rows:${tmpl};gap:8px 10px;">
          ${items.join("")}
        </div>
      </div></div>`;
    }
    // ---------- Zusammenfassung für die Startseiten-Kachel ----------
    // liefert { days[7], items[], school[], ftToday, nextFt, error }
    async tileData(hass, maxItems = 3) {
      if (hass) this._hass = hass;
      if (!this._o || !this._hass) return null;
      const o = this._o;
      const now = new Date();
      const t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const t1 = addDays(t0, 1), t2 = addDays(t0, 2);
      let evs = [];
      try {
        const res = await this._hass.callApi("GET", `calendars/${o.entity}?start=${encodeURIComponent(addDays(t0, -2).toISOString())}&end=${encodeURIComponent(addDays(t0, 75).toISOString())}`);
        evs = (res || []).map((e) => this._norm(e)).filter(Boolean).sort((x, y) => x.s - y.s || (y.allDay ? 1 : 0) - (x.allDay ? 1 : 0));
      } catch (err) {
        return { error: (err && err.body && err.body.message) || (err && err.message) || "Kalender konnte nicht geladen werden" };
      }
      const at = (base, t) => new Date(base.getFullYear(), base.getMonth(), base.getDate(), Number(t.slice(0, 2)), Number(t.slice(3, 5)));
      // tatsächlicher Zeitraum (ganztägige Dienste mit Zeiten aus der Vorlage)
      const span = (ev) => {
        const sh = this._shift(ev);
        if (sh && ev.allDay && sh.from) return { s: at(ev.s, sh.from), e: at(sh.to <= sh.from ? addDays(ev.s, 1) : ev.s, sh.to) };
        return { s: ev.s, e: ev.e };
      };
      const toItem = (ev, day) => {
        const sh = this._shift(ev);
        const started = ev.s < day;
        let time;
        if (ev.allDay) time = "ganztägig";
        else time = started ? `bis ${hm(ev.e)}` : hm(ev.s);
        const color = ev.tags.includes(o.shared_tag) ? this._tag(o.shared_tag).color : this._tag(ev.tag).color;
        return { time, title: this._label(ev), color, icon: this._icon(ev), shift: !!sh, people: ev.tags.filter((t) => t !== "Allgemein"), prio: ev.prio, prioColor: PRIO[ev.prio] ? PRIO[ev.prio].color : null, prioIcon: PRIO[ev.prio] ? PRIO[ev.prio].icon : null };
      };
      const dayList = (day, onlyFuture) => {
        const d1 = addDays(day, 1);
        return evs.filter((ev) => !this._shift(ev) && ev.s < d1 && (ev.e > day || (!ev.allDay && ev.s >= day)) && (!onlyFuture || ev.allDay || ev.e > now)).map((ev) => toItem(ev, day));
      };
      const today = dayList(t0, true);
      const tomorrow = dayList(t1, false);
      // danach: die nächsten Termine ab übermorgen (mit Datum)
      const later = evs
        .filter((ev) => !this._shift(ev) && ev.s >= t2)
        .slice(0, maxItems)
        .map((ev) => Object.assign(toItem(ev, t2), { when: `${DAYS[ev.s.getDay()]} ${ev.s.getDate()}.${ev.s.getMonth() + 1}.` }));
      // nächster Dienst (Personen-Vorlagen, z.B. Kathrin)
      let nextShift = null;
      for (const g of o.person_presets || []) {
        const ev = evs.find((x) => x.tags.includes(g.tag) && this._shift(x) && span(x).e > now);
        if (!ev) continue;
        const sp = span(ev);
        const sd = new Date(sp.s.getFullYear(), sp.s.getMonth(), sp.s.getDate());
        const running = sp.s <= now && sp.e > now;
        const when = running ? "jetzt" : ymd(sd) === ymd(t0) ? "heute" : ymd(sd) === ymd(t1) ? "morgen" : `${DAYS[sd.getDay()]} ${sd.getDate()}.${sd.getMonth() + 1}.`;
        nextShift = { person: g.tag, color: this._tag(g.tag).color, title: ev.summary.trim(), when, time: running ? `bis ${hm(sp.e)}` : `${hm(sp.s)}–${hm(sp.e)}`, icon: this._icon(ev) };
        break;
      }
      // Schule heute (oder morgen, wenn heute keine/vorbei)
      const nowHm = hm(now);
      const school = (o.timetables || []).map((tt) => {
        const c = this._tag(tt.person).color;
        const sch = this._school(tt, t0);
        if (sch && nowHm < tt.periods[sch.lessons.reduce((a2, x, i) => (x ? i : a2), 0)][1]) return { person: tt.person, color: c, text: `heute bis ${sch.to}` };
        const b2 = schoolBreak(t0);
        if (b2) return { person: tt.person, color: c, text: b2, free: true };
        const sm = this._school(tt, t1);
        if (sm) return { person: tt.person, color: c, text: `morgen ${sm.from}–${sm.to}` };
        return { person: tt.person, color: c, text: "frei", free: true };
      });
      const hol = holidays(t0.getFullYear()).red[ymd(t0)] || null;
      return {
        date: t0,
        dateText: `${DAYS_LONG[t0.getDay()]}, ${t0.getDate()}. ${MONTHS[t0.getMonth()]} ${t0.getFullYear()}`,
        holiday: hol,
        today, tomorrow, later,
        tomorrowLabel: `${DAYS_LONG[t1.getDay()]}, ${t1.getDate()}.${t1.getMonth() + 1}.`,
        school, nextShift,
        ftToday: this._familyTime(t0, evs),
        ftTomorrow: this._familyTime(t1, evs),
        nextFt: this._nextFamilyTimes(1, 70, evs)[0] || null,
      };
    }

    // Haben an diesem Tag alle frei? (Familienzeit)
    _familyTime(d, all) {
      const o = this._o;
      const d0 = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      const d1 = addDays(d0, 1);
      const evs = (all || this._events).filter((ev) => ev.s < d1 && ev.e > d0);
      const vac = /urlaub|ferien|\bfrei\b/i;
      // gemeinsamer Urlaub = immer Familienzeit
      if (evs.some((ev) => ev.allDay && ev.tags.includes(o.shared_tag) && vac.test(ev.summary))) return true;
      // Schule
      for (const tt of o.timetables || []) if (this._school(tt, d0)) return false;
      // Arbeitstage
      const dow = d0.getDay();
      const hol = !!holidays(d0.getFullYear()).red[ymd(d0)];
      for (const [who, days] of Object.entries(o.work_days || {})) {
        if (hol || !days.includes(dow)) continue;
        const onVac = evs.some((ev) => ev.allDay && vac.test(ev.summary) && ev.tags.includes(who));
        if (!onVac) return false;
      }
      // Dienste im Zeitfenster
      const at = (base, t) => new Date(base.getFullYear(), base.getMonth(), base.getDate(), Number(t.slice(0, 2)), Number(t.slice(3, 5)));
      const a = at(d0, o.ft_from), b = at(d0, o.ft_to);
      for (const ev of evs) {
        const sh = this._shift(ev);
        if (!sh) continue;
        let s = ev.s, e = ev.e;
        if (ev.allDay) {
          if (!sh.from) return false;
          s = at(d0, sh.from);
          e = at(sh.to <= sh.from ? d1 : d0, sh.to);
        }
        if (s < b && e > a) return false;
      }
      return true;
    }
    // nächste Familienzeiten (zusammenhängende Tage als Zeitraum)
    _nextFamilyTimes(maxRanges = 5, days = 70, all) {
      const out = [];
      const t0 = new Date();
      let cur = null;
      for (let i = 0; i < days && out.length < maxRanges; i++) {
        const d = addDays(new Date(t0.getFullYear(), t0.getMonth(), t0.getDate()), i);
        if (this._familyTime(d, all)) {
          if (cur) cur.to = d;
          else cur = { from: d, to: d };
        } else if (cur) {
          out.push(cur);
          cur = null;
        }
      }
      if (cur && out.length < maxRanges) out.push(cur);
      return out;
    }
    _ftListHtml() {
      const o = this._o;
      const list = this._nextFamilyTimes();
      const fmt = (d) => `${DAYS[d.getDay()]} ${d.getDate()}. ${MONTHS[d.getMonth()].slice(0, 3)}`;
      return `<div style="margin-top:22px;">
        <div style="display:flex;align-items:center;gap:10px;font-size:24px;font-weight:600;margin-bottom:6px;"><ha-icon icon="${FT_ICON}" style="--mdc-icon-size:28px;color:${FT_COLOR};"></ha-icon>Nächste Familienzeit</div>
        ${
          list.length
            ? list
                .map((r) => {
                  const n = Math.round((r.to - r.from) / 86400000) + 1;
                  return `<div data-mday="${ymd(r.from)}" style="display:flex;align-items:center;gap:12px;padding:10px 12px;margin:6px 0;border-radius:12px;cursor:pointer;background:${this._rgba(FT_COLOR, 0.12)};border:1px solid ${this._rgba(FT_COLOR, 0.35)};">
                    <span style="font-size:21px;font-weight:600;">${fmt(r.from)}${n > 1 ? ` – ${fmt(r.to)}` : ""}</span>
                    <span style="flex:1;"></span>
                    <span style="font-size:18px;color:${o.muted_color};">${n > 1 ? `${n} Tage` : "1 Tag"}</span>
                  </div>`;
                })
                .join("")
            : `<div style="font-size:20px;color:${o.muted_color};">In den nächsten Wochen kein Tag, an dem alle frei haben.</div>`
        }
      </div>`;
    }
    _ftLine(d) {
      if (!this._familyTime(d)) return "";
      return `<div style="display:flex;align-items:center;gap:10px;font-size:20px;color:${FT_COLOR};padding:6px 4px;font-weight:600;"><ha-icon icon="${FT_ICON}" style="--mdc-icon-size:24px;"></ha-icon>Familienzeit – alle haben frei</div>`;
    }
    _weekColor(d) {
      const wc = this._o.week_colors;
      return wc[isoWeek(d) % wc.length];
    }
    _icon(ev) {
      if (ev.birthday) return "mdi:cake-variant";
      const hit = this._icons.find(([re]) => re.test(ev.summary));
      return hit ? hit[1] : null;
    }
    _iconHtml(ev, size, color) {
      const ic = this._icon(ev);
      return ic ? `<ha-icon icon="${ic}" style="--mdc-icon-size:${size}px;color:${color};flex:0 0 auto;vertical-align:-${Math.round(size / 6)}px;"></ha-icon>` : "";
    }
    // Wichtigkeits-Symbol (leer bei normal)
    _prioHtml(ev, size) {
      const p = PRIO[ev.prio];
      return p ? `<ha-icon icon="${p.icon}" title="${p.label}" style="--mdc-icon-size:${size}px;color:${p.color};flex:0 0 auto;"></ha-icon>` : "";
    }
    // Glocke bei Terminen mit Erinnerung am Tablet/TV
    _remindHtml(ev, size) {
      return ev.remind ? `<ha-icon icon="${REMIND_ICON}" title="Erinnerung ${REMIND[ev.remind].label}" style="--mdc-icon-size:${size}px;color:${this._o.muted_color};flex:0 0 auto;"></ha-icon>` : "";
    }
    _prioStyle(ev) {
      const p = PRIO[ev.prio];
      return p ? `box-shadow:inset 0 0 0 ${ev.prio === 2 ? 2 : 1}px ${this._rgba(p.color, 0.75)};` : "";
    }
    _evKey(ev) {
      return `${ev.uid || ""}|${ev.recurrence_id || ""}|${ev.s.getTime()}`;
    }
    _visible() {
      if (this._view === "family") return this._events;
      return this._filter ? this._events.filter((ev) => ev.tags.includes(this._filter)) : this._events;
    }
    _onDay(dayStr) {
      const d0 = parseYmd(dayStr),
        d1 = addDays(d0, 1);
      return this._visible().filter((ev) => ev.s < d1 && (ev.e > d0 || (!ev.allDay && ev.s >= d0)));
    }
    _label(ev) {
      return `${ev.summary}${ev.age != null ? ` (${ev.age})` : ""}`;
    }

    // ---------- Darstellung ----------
    // Farbe Richtung Weiß aufhellen (f = 0..1)
    _light(hex, f) {
      if (!hex || !hex.startsWith("#")) return hex;
      const n = parseInt(hex.slice(1), 16);
      const mix = (v) => Math.round(v + (255 - v) * f);
      return `rgb(${mix((n >> 16) & 255)},${mix((n >> 8) & 255)},${mix(n & 255)})`;
    }
    // Farbstreifen: bei mehreren Personen in Abschnitte geteilt
    _stripe(ev) {
      const cs = ev.tags.map((t) => this._tag(t).color);
      if (cs.length < 2) return cs[0];
      const step = 100 / cs.length;
      return `linear-gradient(to bottom, ${cs.map((c, i) => `${c} ${i * step}%, ${c} ${(i + 1) * step}%`).join(", ")})`;
    }
    _rgba(hex, a) {
      if (!hex || !hex.startsWith("#")) return hex;
      const n = parseInt(hex.slice(1), 16);
      return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
    }
    _css() {
      const o = this._o;
      return `
        .hcp_wrap { position:fixed;inset:0;z-index:1200;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center; }
        .hcp_box { width:2640px;height:1600px;max-width:96%;max-height:94%;background:${o.bg};backdrop-filter:blur(${o.blur}px);-webkit-backdrop-filter:blur(${o.blur}px);border:1px solid rgba(255,255,255,0.14);border-radius:24px;box-sizing:border-box;padding:28px 40px;display:flex;flex-direction:column;color:${o.text_color};font-family:inherit;position:relative; }
        .hcp_btn { display:inline-flex;align-items:center;justify-content:center;gap:10px;background:rgba(255,255,255,0.08);color:${o.text_color};border:1px solid rgba(255,255,255,0.18);border-radius:999px;padding:10px 24px;font-size:22px;font-family:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent;white-space:nowrap; }
        .hcp_btn.on { background:rgba(255,255,255,0.22);border-color:${o.text_color};font-weight:600; }
        .hcp_btn.primary { background:${o.accent_color};color:#14181d;border-color:${o.accent_color};font-weight:600; }
        .hcp_btn.warn { background:rgba(201,138,133,0.28);border-color:rgba(201,138,133,0.7); }
        .hcp_btn:active { transform:scale(.97); }
        .hcp_grid { display:grid;grid-template-columns:repeat(7,1fr);gap:4px; }
        .hcp_wd { text-align:center;font-size:18px;color:${o.muted_color};padding:2px 0 4px 0; }
        .hcp_day { border-radius:10px;padding:4px 7px;min-height:0;display:flex;flex-direction:column;gap:2px;cursor:pointer;background:rgba(255,255,255,0.025);border:2px solid transparent;overflow:hidden;-webkit-tap-highlight-color:transparent; }
        .hcp_day.out { opacity:.3; }
        .hcp_day .hcp_num { color:${o.muted_color};font-weight:400; }
        .hcp_day.we { background:rgba(255,255,255,0.045); }
        .hcp_day.has { background:rgba(255,255,255,0.11);border-color:rgba(255,255,255,0.2); }
        .hcp_day.has .hcp_num { color:${o.text_color};font-weight:700; }
        .hcp_day.ft { background:${this._rgba(FT_COLOR, 0.1)};border-color:${this._rgba(FT_COLOR, 0.6)}; }
        .hcp_day.sel { border-color:${o.text_color};background:rgba(255,255,255,0.14); }
        .hcp_num { font-size:20px;font-weight:600;min-width:32px;height:32px;line-height:32px;text-align:center;border-radius:50%;align-self:flex-start; }
        .hcp_day.today .hcp_num { background:${o.today_color};color:#1c1c1c; }
        .hcp_day.today { background:${this._rgba(o.today_color, 0.2)};border-color:${this._rgba(o.today_color, 0.75)}; }
        .hcp_chip { font-size:16px;line-height:1.3;padding:0 6px;border-radius:5px;white-space:nowrap;overflow:hidden;border-left:4px solid;display:flex;align-items:center;gap:4px; }
        .hcp_ev { display:flex;gap:16px;align-items:flex-start;padding:14px 4px;border-top:1px solid rgba(255,255,255,0.08);cursor:pointer; }
        .hcp_scroll { overflow-y:auto;min-height:0; }
        .hcp_scroll::-webkit-scrollbar { width:8px; } .hcp_scroll::-webkit-scrollbar-thumb { background:#3a3f47;border-radius:4px; }
        .hcp_search { display:flex;align-items:center;gap:12px;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.18);border-radius:999px;padding:10px 20px;margin-bottom:18px; }
        .hcp_search input { flex:1;min-width:0;background:transparent;border:0;outline:none;color:${o.text_color};font-size:24px;font-family:inherit; }
        .hcp_frow2 { display:grid;grid-template-columns:250px minmax(0,1fr);gap:24px;align-items:center;padding:8px 4px;border-bottom:1px solid rgba(255,255,255,0.07);min-height:56px; }
        .hcp_flbl { display:flex;align-items:center;gap:12px;font-size:21px;color:${o.muted_color}; }
        .hcp_fctl { display:flex;flex-wrap:wrap;align-items:center;gap:10px;min-width:0; }
        .hcp_pgrid { display:grid;grid-template-columns:repeat(auto-fill, minmax(180px, 1fr));gap:8px;width:100%; }
        .hcp_pgrid .hcp_tag { justify-content:flex-start;min-width:0;box-sizing:border-box; }
        .hcp_ptxt { white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0; }
        .hcp_fgrp { font-size:17px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:${o.accent_color};padding:14px 4px 4px 4px; }
        .hcp_fgrp:first-child { padding-top:4px; }
        .hcp_in { width:100%;box-sizing:border-box;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.2);border-radius:12px;color:${o.text_color};font-size:26px;font-family:inherit;padding:10px 18px; }
        .hcp_in:focus { outline:none;border-color:${o.accent_color}; }
        .hcp_field { display:flex;align-items:center;gap:14px;width:100%;box-sizing:border-box;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.2);border-radius:12px;color:${o.text_color};font-size:26px;padding:10px 18px;cursor:pointer;-webkit-tap-highlight-color:transparent; }
        .hcp_field:active { background:rgba(255,255,255,0.14); }
        .hcp_tag { display:inline-flex;align-items:center;gap:10px;border-radius:999px;padding:9px 20px;font-size:21px;cursor:pointer;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.05);-webkit-tap-highlight-color:transparent; }
        .hcp_dot { width:14px;height:14px;border-radius:50%;flex:0 0 auto; }
        .hcp_pk { position:absolute;inset:0;border-radius:24px;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;z-index:5; }
        .hcp_pkbox { background:#20232a;border:1px solid rgba(255,255,255,0.16);border-radius:22px;padding:30px 36px;box-shadow:0 20px 60px rgba(0,0,0,0.5); }
        .hcp_cell { display:flex;align-items:center;justify-content:center;border-radius:14px;font-size:28px;cursor:pointer;background:rgba(255,255,255,0.05);-webkit-tap-highlight-color:transparent;font-variant-numeric:tabular-nums; }
        .hcp_cell.on { background:${o.accent_color};color:#14181d;font-weight:700; }
        .hcp_cell.out { opacity:.3; }
        .hcp_cell:active { transform:scale(.95); }
        .hcp_wxd { display:flex;flex-direction:column;align-items:center;text-align:center;background:rgba(255,255,255,0.05);border:2px solid transparent;border-radius:16px;padding:12px 8px;cursor:pointer;-webkit-tap-highlight-color:transparent; }
        .hcp_wxd.sel { border-color:rgba(255,255,255,0.5); }
        .hcp_seg { display:inline-flex;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.16);border-radius:999px;padding:4px;gap:4px; }
        .hcp_seg button { background:transparent;border:0;color:${o.muted_color};font-size:22px;font-family:inherit;padding:8px 22px;border-radius:999px;cursor:pointer;display:inline-flex;align-items:center;gap:8px;-webkit-tap-highlight-color:transparent; }
        .hcp_seg button.on { background:rgba(255,255,255,0.2);color:${o.text_color};font-weight:600; }
        .hcp_tbl { position:relative;overflow-y:auto;min-height:0;flex:1; }
        .hcp_tbl::-webkit-scrollbar { width:8px; } .hcp_tbl::-webkit-scrollbar-thumb { background:#3a3f47;border-radius:4px; }
        .hcp_fhead { position:sticky;top:0;z-index:3;display:grid;gap:0 8px;background:#1e2126;border-bottom:1px solid rgba(255,255,255,0.14);padding:10px 0; }
        .hcp_fhead > div { font-size:30px;font-weight:600;display:flex;align-items:center;gap:10px;padding:0 6px; }
        .hcp_fmon { font-size:28px;font-weight:600;padding:22px 10px 10px 10px;border-bottom:1px solid rgba(255,255,255,0.14); }
        .hcp_frow { display:grid;gap:6px 8px;padding:12px 6px 12px 0;margin-bottom:6px;background:rgba(255,255,255,0.035);border:1px solid rgba(255,255,255,0.09);border-radius:12px;min-height:${o.row_height}px;box-sizing:border-box;align-items:stretch; }
        .hcp_school { border:2px dashed;border-left-width:5px;background:transparent !important; }
        .hcp_kw { font-size:24px;font-weight:600;color:${o.muted_color};padding:0 0 6px 10px;margin-top:22px;letter-spacing:.5px; }
        .hcp_frow.today { background:${this._rgba(o.today_color, 0.13)};border-color:${this._rgba(o.today_color, 0.45)}; }
        .hcp_frow.sel { box-shadow:inset 0 0 0 2px rgba(255,255,255,0.45); }
        .hcp_fday { display:flex;align-items:center;gap:10px;padding:0 10px;cursor:pointer;font-variant-numeric:tabular-nums;-webkit-tap-highlight-color:transparent; }
        .hcp_fwx { display:flex;align-items:flex-start;padding-top:10px;gap:4px;font-size:18px;color:${o.muted_color};font-variant-numeric:tabular-nums; }
        .hcp_fcell { display:flex;flex-direction:column;gap:6px;min-height:${Math.max(44, o.row_height - 24)}px;cursor:pointer;border-radius:8px;padding:2px;border-left:1px solid rgba(255,255,255,0.06);-webkit-tap-highlight-color:transparent; }
        .hcp_fcell.cur { background:rgba(255,255,255,0.07);outline:1px dashed rgba(255,255,255,0.35); }
        .hcp_ffam { display:flex;flex-wrap:wrap;gap:4px 8px; }
        .hcp_ffam .hcp_pill { flex:1 1 320px; }
        .hcp_pill { font-size:20px;line-height:1.3;padding:7px 10px;border-radius:8px;border-left:5px solid;display:flex;align-items:center;gap:8px;cursor:pointer;min-width:0;-webkit-tap-highlight-color:transparent; }
        .hcp_pill .t { white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0; }
        .hcp_pill.cont { opacity:.6; }
        .hcp_pill.on { box-shadow:0 0 0 2px rgba(255,255,255,0.6); }
        .hcp_mini { display:grid;grid-template-columns:repeat(7,1fr);gap:4px; }
        .hcp_md { position:relative;height:96px;border-radius:10px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;cursor:pointer;background:rgba(255,255,255,0.025);border:2px solid transparent;font-size:28px;font-weight:400;color:${o.muted_color};font-variant-numeric:tabular-nums;-webkit-tap-highlight-color:transparent; }
        .hcp_md.out { visibility:hidden; }
        .hcp_md.we { background:rgba(255,255,255,0.045); }
        .hcp_md.ft { border-color:${this._rgba(FT_COLOR, 0.65)}; }
        .hcp_md.ft::after { content:"";position:absolute;top:6px;right:6px;width:8px;height:8px;border-radius:50%;background:${FT_COLOR}; }
        .hcp_md.has { background:rgba(255,255,255,0.15);border-color:rgba(255,255,255,0.22);color:${o.text_color};font-weight:700; }
        .hcp_md.sel { border-color:${o.text_color};background:rgba(255,255,255,0.1); }
        .hcp_md.today { background:${this._rgba(o.today_color, 0.22)};border-color:${this._rgba(o.today_color, 0.75)}; }
        .hcp_md.today span.n { background:${o.today_color};color:#1c1c1c;border-radius:50%;width:44px;height:44px;line-height:44px;text-align:center; }
        .hcp_wxi { position:absolute;top:3px;right:5px;font-size:15px;display:flex;align-items:center;gap:2px;font-variant-numeric:tabular-nums; }
      `;
    }

    _render() {
      if (!this._o || this.style.display === "none") return;
      const o = this._o;
      const canCreate = this._supports(FEATURE_CREATE);
      const now = new Date();
      const m0 = new Date(now.getFullYear(), now.getMonth() + this._offset, 1);
      const m1 = new Date(now.getFullYear(), now.getMonth() + this._offset + 1, 1);
      const filt = (name, color) => `<span class="hcp_tag" data-filter="${esc(name || "")}" style="padding:6px 14px;font-size:19px;${(this._filter || "") === (name || "") ? `background:rgba(255,255,255,0.2);border-color:${o.text_color};font-weight:600;` : ""}">${color ? `<span class="hcp_dot" style="background:${color};"></span>` : ""}${esc(name || "Alle")}</span>`;
      const wxToday = this._wx && this._wx[ymd(now)];
      const wxBtn = o.weather_entity
        ? `<button class="hcp_btn ${this._wxOpen ? "on" : ""}" data-k="wx" style="margin-right:6px;"><ha-icon icon="${wxToday ? WX_ICON[wxToday.condition] || "mdi:weather-partly-cloudy" : "mdi:weather-partly-cloudy"}" style="--mdc-icon-size:30px;color:${wxToday ? wxColor(wxToday.condition) : o.muted_color};"></ha-icon>${wxToday && wxToday.hi != null ? `${wxToday.hi}°` : ""} 7 Tage<ha-icon icon="mdi:chevron-${this._wxOpen ? "up" : "down"}" style="--mdc-icon-size:24px;"></ha-icon></button>`
        : "";
      const scrolls = {};
      this.querySelectorAll("[data-sk]").forEach((el) => (scrolls[el.dataset.sk] = el.scrollTop));
      this.innerHTML = `
        <style>${this._css()}</style>
        <div class="hcp_wrap">
          <div class="hcp_box">
            <div style="display:flex;align-items:center;gap:16px;margin-bottom:18px;">
              <ha-icon icon="mdi:calendar-heart" style="--mdc-icon-size:42px;color:#D2AE62;"></ha-icon>
              <span style="font-size:36px;font-weight:600;margin-right:10px;">${esc(o.title)}</span>
              <span class="hcp_seg"><button class="${this._view === "family" ? "on" : ""}" data-view="family"><ha-icon icon="mdi:table-account" style="--mdc-icon-size:24px;"></ha-icon>Familie</button><button class="${this._view === "month" ? "on" : ""}" data-view="month"><ha-icon icon="mdi:calendar-month-outline" style="--mdc-icon-size:24px;"></ha-icon>Monat</button></span>
              ${this._view === "month" ? `<span style="display:flex;gap:8px;flex-wrap:wrap;">${filt(null)}${o.tags.map((t) => filt(t.name, t.color)).join("")}</span>` : ""}
              <span style="flex:1;"></span>
              ${(o.timetables || [])
                .map((t, i) => `<button class="hcp_btn ${this._tt && this._tt.i === i ? "on" : ""}" data-ttbtn="${i}" style="margin-right:4px;gap:8px;"><ha-icon icon="mdi:school-outline" style="--mdc-icon-size:26px;color:${this._tag(t.person).color};"></ha-icon>${esc(t.person)}</button>`)
                .join("")}
              ${wxBtn}
              ${canCreate ? `<button class="hcp_btn primary" data-k="new"><ha-icon icon="mdi:plus" style="--mdc-icon-size:28px;"></ha-icon>Neuer Termin</button>` : ""}
              <span data-k="close" style="cursor:pointer;margin-left:16px;display:inline-flex;"><ha-icon icon="mdi:close" style="--mdc-icon-size:46px;color:${o.muted_color};"></ha-icon></span>
            </div>
            ${this._wxOpen ? this._wxStripHtml() : ""}
            ${this._view === "family" ? this._familyLayout(m0, canCreate) : this._form ? `<div style="display:flex;flex-direction:column;flex:1;min-height:0;">${this._formHtml()}</div>` : `
            <div style="display:grid;grid-template-columns:minmax(0,1fr) ${o.month_list_width}px;gap:36px;flex:1;min-height:0;">
              <div style="display:flex;flex-direction:column;min-height:0;gap:10px;">
                <div style="display:flex;align-items:center;gap:12px;">
                  <button class="hcp_btn" data-k="prev"><ha-icon icon="mdi:chevron-left" style="--mdc-icon-size:28px;"></ha-icon></button>
                  <button class="hcp_btn ${this._offset === 0 ? "on" : ""}" data-k="today">Heute</button>
                  <button class="hcp_btn" data-k="next"><ha-icon icon="mdi:chevron-right" style="--mdc-icon-size:28px;"></ha-icon></button>
                </div>
                <div style="display:grid;grid-template-rows:1fr 1fr;gap:18px;flex:1;min-height:0;">${this._monthHtml(m0)}${this._monthHtml(m1)}</div>
              </div>
              <div style="display:flex;flex-direction:column;min-height:0;border-left:1px solid rgba(255,255,255,0.1);padding-left:36px;">
                ${this._listHtml(canCreate)}
              </div>
            </div>`}
            ${this._picker ? this._pickerHtml() : ""}
            ${this._tt ? this._ttHtml() : ""}
            ${this._evModal ? this._evModalHtml() : ""}
          </div>
        </div>`;
      this._wire();
      this.querySelectorAll("[data-sk]").forEach((el) => {
        if (scrolls[el.dataset.sk] != null) el.scrollTop = scrolls[el.dataset.sk];
      });
      // Tabelle zu einem Tag scrollen (beim Öffnen: heute)
      const tbl = this.querySelector('[data-sk="tbl"]');
      if (tbl && this._scrollTo) {
        if (this._scrollTo === "top") tbl.scrollTop = 0;
        else {
          const row = tbl.querySelector(`[data-row="${this._scrollTo}"]`);
          const head = tbl.querySelector(".hcp_fhead");
          if (row) tbl.scrollTop = Math.max(0, row.offsetTop - (head ? head.offsetHeight : 0) - 8);
        }
        this._scrollTo = null;
      }
      if (tbl) {
        tbl.addEventListener("scroll", () => {
          if (this._miniRaf) return;
          this._miniRaf = requestAnimationFrame(() => {
            this._miniRaf = null;
            this._syncMini(tbl);
          });
        });
        this._syncMini(tbl);
      }
    }

    // Monatsblatt links an den sichtbaren Monat der Tabelle anpassen (nur
    // das Blatt neu zeichnen, damit das Scrollen nicht unterbrochen wird)
    _syncMini(tbl) {
      if (!tbl.isConnected) return; // alte Tabelle nach Neuaufbau
      const head = tbl.querySelector(".hcp_fhead");
      const top = tbl.scrollTop + (head ? head.offsetHeight : 0) + 40;
      let cur = null;
      tbl.querySelectorAll("[data-mon]").forEach((el) => {
        if (el.offsetTop <= top) cur = el.dataset.mon;
      });
      if (!cur) return;
      const m = parseYmd(cur);
      if (this._miniM && this._miniM.getTime() === m.getTime()) return;
      this._miniM = m;
      const box = this.querySelector("[data-minibox]");
      const title = this.querySelector("[data-minititle]");
      if (box) box.innerHTML = this._miniHtml(m);
      if (title) title.innerHTML = this._miniTitle(m);
    }

    // ---------- Ansicht "Familie" ----------
    _miniTitle(m) {
      return `${MONTHS[m.getMonth()]} <span style="color:${this._o.muted_color};font-weight:400;">${m.getFullYear()}</span>`;
    }
    _familyLayout(m0, canCreate) {
      const o = this._o;
      // Monatsblatt: Monat, der in der Tabelle gerade sichtbar ist
      const mm = this._miniM && this._miniM.getTime() !== m0.getTime() && this._miniM.getTime() === new Date(m0.getFullYear(), m0.getMonth() + 1, 1).getTime() ? this._miniM : m0;
      return `<div style="display:grid;grid-template-columns:640px minmax(0,1fr);gap:36px;flex:1;min-height:0;">
        <div style="display:flex;flex-direction:column;min-height:0;gap:12px;">
          <div style="display:flex;align-items:center;gap:12px;">
            <button class="hcp_btn" data-k="prev"><ha-icon icon="mdi:chevron-left" style="--mdc-icon-size:28px;"></ha-icon></button>
            <span data-minititle style="flex:1;text-align:center;font-size:30px;font-weight:600;">${this._miniTitle(mm)}</span>
            <button class="hcp_btn" data-k="next"><ha-icon icon="mdi:chevron-right" style="--mdc-icon-size:28px;"></ha-icon></button>
            <button class="hcp_btn ${this._offset === 0 ? "on" : ""}" data-k="today">Heute</button>
          </div>
          <div data-minibox>${this._miniHtml(mm)}</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px 16px;font-size:18px;color:${o.muted_color};margin-top:2px;">${o.tags
            .map((t) => `<span style="display:inline-flex;align-items:center;gap:6px;"><span class="hcp_dot" style="background:${t.color};width:11px;height:11px;"></span>${esc(t.name)}</span>`)
            .join("")}</div>
          <div class="hcp_scroll" style="flex:1;border-top:1px solid rgba(255,255,255,0.1);">
            ${this._ftListHtml()}
            ${canCreate ? `<div style="font-size:18px;color:${o.muted_color};margin-top:18px;line-height:1.4;">Termin antippen = Details, Bearbeiten, Löschen. Leeres Feld zweimal antippen = neuer Termin für diese Person an diesem Tag.</div>` : ""}
          </div>
        </div>
        <div style="display:flex;flex-direction:column;min-height:0;border-left:1px solid rgba(255,255,255,0.1);padding-left:32px;">
          ${this._form ? `<div style="display:flex;flex-direction:column;min-height:0;flex:1;">${this._formHtml()}</div>` : this._tableHtml(m0)}
        </div>
      </div>`;
    }

    _miniHtml(m) {
      const first = new Date(m.getFullYear(), m.getMonth(), 1);
      const lead = (first.getDay() + 6) % 7;
      const start = addDays(first, -lead);
      const weeks = Math.ceil((lead + new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate()) / 7);
      const today = ymd(new Date());
      const cells = [];
      for (let i = 0; i < weeks * 7; i++) {
        const d = addDays(start, i);
        const k = ymd(d);
        const out = d.getMonth() !== m.getMonth();
        const colors = [...new Set(out ? [] : this._onDay(k).flatMap((ev) => ev.tags.map((t) => this._tag(t).color)))].slice(0, 5);
        cells.push(`<div class="hcp_md ${out ? "out" : ""} ${k === today ? "today" : ""} ${k === this._sel ? "sel" : ""} ${d.getDay() === 0 || d.getDay() === 6 ? "we" : ""} ${colors.length ? "has" : ""} ${!out && this._familyTime(d) ? "ft" : ""}" data-mday="${k}">
          <span class="n" style="${!out && (d.getDay() === 0 || holidays(d.getFullYear()).red[k]) && k !== today ? `color:${HOLIDAY_COLOR};` : ""}">${d.getDate()}</span>
          <span style="display:flex;gap:4px;height:12px;">${colors.map((c) => `<span style="width:12px;height:12px;border-radius:50%;background:${this._light(c, 0.3)};"></span>`).join("")}</span>
        </div>`);
      }
      return `<div class="hcp_mini">${["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((w) => `<div class="hcp_wd">${w}</div>`).join("")}${cells.join("")}</div>`;
    }

    // Termin entspricht einer Personen-Vorlage (z.B. Dienst "8er" für Kathrin)?
    _shift(ev) {
      const t = ev.summary.trim().toLowerCase();
      for (const g of this._o.person_presets || []) {
        if (!ev.tags.includes(g.tag)) continue;
        const it = g.items.find((x) => x.title.toLowerCase() === t);
        if (it) return it;
      }
      return null;
    }
    // "7–15" für die Monatsansicht (bei ganztägigen Diensten aus der Vorlage)
    _shiftShort(ev) {
      const sh = this._shift(ev);
      const f = (x) => {
        const [h, m] = x.split(":").map(Number);
        return m ? `${h}:${pad(m)}` : `${h}`;
      };
      if (ev.allDay && sh && sh.from) return `${f(sh.from)}–${f(sh.to)}`;
      return `${f(hm(ev.s))}–${f(hm(ev.e))}`;
    }
    _pillHtml(ev, dayStr, c) {
      const o = this._o;
      const d0 = parseYmd(dayStr);
      const cont = ev.s < d0; // mehrtägig, schon vorher begonnen
      const key = this._evKey(ev);
      let time = "";
      if (!ev.allDay) time = cont ? `bis ${hm(ev.e)}` : hm(ev.s);
      const sh = this._shift(ev);
      if (sh) {
        // Dienst: Zeitraum links, Kürzel als Plakette
        const range = ev.allDay ? (sh.from ? `${sh.from}–${sh.to}` : "ganztägig") : cont ? `bis ${hm(ev.e)}` : `${hm(ev.s)}–${hm(ev.e)}`;
        return `<div class="hcp_pill ${cont ? "cont" : ""} ${this._detail === key ? "on" : ""}" data-tev="${esc(key)}" data-tday="${dayStr}" style="background:${this._rgba(c, 0.22)};border-left-color:${c};${this._prioStyle(ev)}">
          <span style="color:${o.muted_color};font-variant-numeric:tabular-nums;flex:0 0 auto;">${range}</span>
          <span style="flex:1;min-width:0;"><span style="display:inline-block;background:${this._rgba(c, 0.55)};color:#14181d;font-weight:700;border-radius:6px;padding:1px 10px;">${cont ? "↳ " : ""}${esc(ev.summary.trim())}</span></span>
          ${this._prioHtml(ev, 22)}${this._remindHtml(ev, 22)}${this._iconHtml(ev, 22, c)}
        </div>`;
      }
      return `<div class="hcp_pill ${cont ? "cont" : ""} ${this._detail === key ? "on" : ""}" data-tev="${esc(key)}" data-tday="${dayStr}" style="background:${this._rgba(c, 0.22)};border-left-color:${c};${this._prioStyle(ev)}">
        ${time ? `<span style="color:${o.muted_color};font-variant-numeric:tabular-nums;flex:0 0 auto;">${time}</span>` : ""}<span class="t" style="flex:1;${ev.prio ? "font-weight:600;" : ""}">${cont ? "↳ " : ""}${esc(this._label(ev).replace(/^geburtstag\s*/i, ""))}</span>${this._prioHtml(ev, 22)}${this._remindHtml(ev, 22)}${this._iconHtml(ev, 22, c)}
      </div>`;
    }

    _tableHtml(m) {
      const o = this._o;
      const cols = o.columns;
      const hasWx = !!o.weather_entity;
      const gtc = `150px ${hasWx ? "110px " : ""}repeat(${cols.length}, minmax(0,1fr))`;
      const firstCol = hasWx ? 3 : 2;
      const today = ymd(new Date());
      // ein Termin kann in mehreren Spalten stehen (mehrere Personen)
      const inCol = (ev, c) => ev.tags.includes(c) || (c === cols[cols.length - 1] && !ev.tags.some((t) => cols.includes(t)));
      const head = `<div class="hcp_fhead" style="grid-template-columns:${gtc};">
        <div style="color:${o.muted_color};">Tag</div>
        ${hasWx ? `<div style="color:${o.muted_color};"><ha-icon icon="mdi:weather-partly-cloudy" style="--mdc-icon-size:26px;"></ha-icon></div>` : ""}
        ${cols.map((c) => `<div><span class="hcp_dot" style="background:${this._tag(c).color};"></span>${esc(c)}</div>`).join("")}
      </div>`;
      const rows = [];
      // aktueller und nächster Monat untereinander
      for (let mi = 0; mi < 2; mi++) {
      const mon = new Date(m.getFullYear(), m.getMonth() + mi, 1);
      rows.push(`<div class="hcp_fmon" data-mon="${ymd(mon)}">${MONTHS[mon.getMonth()]} <span style="color:${o.muted_color};font-weight:400;">${mon.getFullYear()}</span></div>`);
      const n = new Date(mon.getFullYear(), mon.getMonth() + 1, 0).getDate();
      for (let i = 1; i <= n; i++) {
        const d = new Date(mon.getFullYear(), mon.getMonth(), i);
        const k = ymd(d);
        const evs = this._onDay(k);
        const fam = evs.filter((ev) => ev.tags.includes(o.shared_tag));
        const rest = evs.filter((ev) => !ev.tags.includes(o.shared_tag));
        const span = fam.length ? "grid-row:1 / span 2;" : "";
        const w = hasWx && this._wx ? this._wx[k] : null;
        const isToday = k === today;
        const hol = holidays(d.getFullYear());
        const red = hol.red[k];
        const note = hol.note[k];
        const sunday = d.getDay() === 0 || !!red;
        const wcol = this._weekColor(d);
        if (d.getDay() === 1 || i === 1) {
          // KW mit Monat und Zeitraum Mo-So, z.B. "KW 42 (Oktober · 12.10. – 18.10.)"
          const w0 = addDays(d, -((d.getDay() + 6) % 7));
          const w1 = addDays(w0, 6);
          const mon = w0.getMonth() === w1.getMonth() ? MONTHS[w0.getMonth()] : `${MONTHS[w0.getMonth()]}/${MONTHS[w1.getMonth()]}`;
          rows.push(`<div class="hcp_kw" style="color:${wcol};">KW ${isoWeek(d)} <span style="font-size:19px;font-weight:400;color:${o.muted_color};">(${mon} · ${w0.getDate()}.${w0.getMonth() + 1}. – ${w1.getDate()}.${w1.getMonth() + 1}.)</span></div>`);
        }
        // Wochenfarbe wie am Wandkalender; Sonn-/Feiertage neutral
        const ft = this._familyTime(d);
        const rowStyle = isToday ? "" : ft ? `background:${this._rgba(FT_COLOR, 0.09)};border-color:${this._rgba(FT_COLOR, 0.4)};` : sunday ? "background:rgba(255,255,255,0.075);border-color:rgba(255,255,255,0.16);" : `background:${this._rgba(wcol, o.week_alpha)};border-color:${this._rgba(wcol, o.week_alpha * 1.6)};`;
        const sb = schoolBreak(d); // Schulferien (für die Spalten der Kinder)
        rows.push(`<div class="hcp_frow ${isToday ? "today" : ""} ${k === this._sel ? "sel" : ""}" data-row="${k}" style="grid-template-columns:${gtc};${rowStyle}">
          <div class="hcp_fday" data-day="${k}" style="${span}flex-wrap:wrap;align-content:flex-start;align-items:center;row-gap:4px;padding-top:4px;">
            <span style="font-size:24px;color:${sunday ? HOLIDAY_COLOR : o.muted_color};width:38px;">${DAYS[d.getDay()]}</span>
            <span style="font-size:38px;font-weight:600;${isToday ? `background:${o.today_color};color:#1c1c1c;border-radius:50%;width:56px;height:56px;line-height:56px;text-align:center;` : sunday ? `color:${HOLIDAY_COLOR};` : ""}">${i}</span>
            ${ft ? `<span style="flex-basis:100%;display:flex;align-items:center;gap:5px;font-size:15px;font-weight:600;color:${FT_COLOR};"><ha-icon icon="${FT_ICON}" style="--mdc-icon-size:18px;"></ha-icon>Familienzeit</span>` : ""}
            ${red || note ? `<span style="flex-basis:100%;font-size:16px;line-height:1.2;color:${red ? HOLIDAY_COLOR : o.muted_color};">${esc(red || note)}</span>` : ""}
          </div>
          ${hasWx ? `<div class="hcp_fwx" style="${span}">${w ? `<ha-icon icon="${WX_ICON[w.condition] || "mdi:weather-cloudy"}" style="--mdc-icon-size:30px;color:${wxColor(w.condition)};"></ha-icon>${w.hi != null ? `<span>${w.hi}°</span>` : ""}` : ""}</div>` : ""}
          ${fam.length ? `<div class="hcp_ffam" style="grid-column:${firstCol} / -1;">${fam.map((ev) => this._pillHtml(ev, k, this._tag(o.shared_tag).color)).join("")}</div>` : ""}
          ${cols
            .map((c) => {
              const ce = rest.filter((ev) => inCol(ev, c));
              // Schule laut Stundenplan
              const ti = (o.timetables || []).findIndex((t) => t.person === c);
              const sch = ti >= 0 ? this._school(o.timetables[ti], d) : null;
              const cc = this._tag(c).color;
              const schHtml = ti >= 0 && sb
                ? `<div class="hcp_pill hcp_school" style="border-color:${this._rgba(cc, 0.35)};color:${o.muted_color};border-style:dotted;"><span class="t" style="flex:1;">${esc(sb)}</span><ha-icon icon="mdi:beach" style="--mdc-icon-size:22px;color:${cc};flex:0 0 auto;opacity:.8;"></ha-icon></div>`
                : sch
                ? `<div class="hcp_pill hcp_school" data-tt="${ti}|${d.getDay()}" style="border-color:${this._rgba(cc, 0.55)};color:${o.muted_color};"><span style="font-variant-numeric:tabular-nums;flex:0 0 auto;">${sch.from}–${sch.to}</span><span class="t" style="flex:1;">Schule</span><ha-icon icon="mdi:school-outline" style="--mdc-icon-size:22px;color:${cc};flex:0 0 auto;"></ha-icon></div>`
                : "";
              return `<div class="hcp_fcell ${this._cell === `${k}|${c}` ? "cur" : ""}" data-cell="${k}|${c}">${schHtml}${ce.map((ev) => this._pillHtml(ev, k, this._tag(c).color)).join("")}${this._cell === `${k}|${c}` && !ce.length ? `<span style="font-size:17px;color:${o.muted_color};padding:8px;">nochmal tippen = neu</span>` : ""}</div>`;
            })
            .join("")}
        </div>`);
      }
      }
      return `<div class="hcp_tbl" data-sk="tbl">${head}${rows.join("")}</div>`;
    }

    _monthHtml(m) {
      const o = this._o;
      const first = new Date(m.getFullYear(), m.getMonth(), 1);
      const lead = (first.getDay() + 6) % 7;
      const start = addDays(first, -lead);
      const weeks = Math.ceil((lead + new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate()) / 7);
      const today = ymd(new Date());
      const cells = [];
      for (let i = 0; i < weeks * 7; i++) {
        const d = addDays(start, i);
        const k = ymd(d);
        const evs = this._onDay(k);
        const out = d.getMonth() !== m.getMonth();
        const chips = evs
          .slice(0, 2)
          .map((ev) => {
            const c = this._tag(ev.tag).color;
            return `<div class="hcp_chip" style="background:${this._rgba(c, 0.2)};border-left-color:${c};"><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;">${
              this._shift(ev) && (!ev.allDay || this._shift(ev).from)
                ? `<b>${esc(ev.summary.trim())}</b> ${this._shiftShort(ev)}`
                : `${!ev.allDay ? hm(ev.s) + " " : ""}${esc(this._label(ev).replace(/^geburtstag\s*/i, ""))}`
            }</span>${this._prioHtml(ev, 16)}${this._remindHtml(ev, 16)}${this._iconHtml(ev, 16, c)}</div>`;
          })
          .join("");
        const w = this._wx && !out && d >= addDays(new Date(), -1) && d < addDays(new Date(), 7) ? this._wx[k] : null;
        const wxi = w ? `<span class="hcp_wxi"><ha-icon icon="${WX_ICON[w.condition] || "mdi:weather-cloudy"}" style="--mdc-icon-size:22px;color:${wxColor(w.condition)};"></ha-icon>${w.hi != null ? `<span style="color:${o.muted_color};">${w.hi}°</span>` : ""}</span>` : "";
        const more = evs.length > 2 ? `<div style="font-size:14px;color:${o.muted_color};padding-left:4px;">+${evs.length - 2}</div>` : "";
        // Symbole: Feiertag, Ferien, Schule je Kind
        const hname = holidays(d.getFullYear()).red[k];
        const brkName = !out ? schoolBreak(d) : null;
        const sIcons = out
          ? ""
          : (o.timetables || [])
              .filter((tt) => this._school(tt, d))
              .map((tt) => `<ha-icon icon="mdi:school-outline" title="${esc(tt.person)}" style="--mdc-icon-size:19px;color:${this._tag(tt.person).color};"></ha-icon>`)
              .join("");
        const ftDay = !out && this._familyTime(d);
        const symRow = `${ftDay ? `<ha-icon icon="${FT_ICON}" title="Familienzeit" style="--mdc-icon-size:20px;color:${FT_COLOR};"></ha-icon>` : ""}${hname && !out ? `<ha-icon icon="mdi:flag-variant-outline" style="--mdc-icon-size:19px;color:${HOLIDAY_COLOR};"></ha-icon>` : ""}${!out && !hname && !brkName && (d.getDay() === 0 || d.getDay() === 6) ? `<ha-icon icon="mdi:sofa-outline" title="frei" style="--mdc-icon-size:19px;color:${o.muted_color};"></ha-icon>` : ""}${brkName && !hname ? `<ha-icon icon="mdi:beach" title="${esc(brkName)}" style="--mdc-icon-size:19px;color:${o.muted_color};"></ha-icon>` : ""}${sIcons}`;
        const hLine = hname && !out ? `<div style="font-size:14px;line-height:1.2;color:${HOLIDAY_COLOR};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(hname)}</div>` : brkName && !out && d.getDate() === 1 ? "" : "";
        cells.push(`<div class="hcp_day ${ftDay ? "ft" : ""} ${evs.length ? "has" : ""} ${out ? "out" : ""} ${k === today ? "today" : ""} ${k === this._sel ? "sel" : ""} ${d.getDay() === 0 || d.getDay() === 6 ? "we" : ""}" data-day="${k}" style="position:relative;"><span class="hcp_num" style="${(d.getDay() === 0 || holidays(d.getFullYear()).red[k]) && k !== today ? `color:${HOLIDAY_COLOR};` : ""}">${d.getDate()}</span>${symRow ? `<span style="position:absolute;top:8px;left:44px;display:flex;gap:2px;align-items:center;">${symRow}</span>` : ""}${wxi}${hLine}${chips}${more}</div>`);
      }
      return `<div style="display:flex;flex-direction:column;min-height:0;">
        <div style="font-size:28px;font-weight:600;margin-bottom:4px;">${MONTHS[m.getMonth()]} <span style="color:${o.muted_color};font-weight:400;">${m.getFullYear()}</span></div>
        <div class="hcp_grid">${["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((w) => `<div class="hcp_wd">${w}</div>`).join("")}</div>
        <div class="hcp_grid" style="flex:1;min-height:0;grid-template-rows:repeat(${weeks},1fr);">${cells.join("")}</div>
      </div>`;
    }

    _evHtml(ev, showDate) {
      const o = this._o;
      const tg = this._tag(ev.tag);
      const shx = this._shift(ev);
      const time = ev.allDay ? (shx && shx.from ? `${shx.from} – ${shx.to}` : "ganztägig") : `${hm(ev.s)} – ${hm(ev.e)}`;
      const dateTxt = showDate ? `${DAYS[ev.s.getDay()]}, ${ev.s.getDate()}. ${MONTHS[ev.s.getMonth()]} · ` : "";
      const key = this._evKey(ev);
      const open = this._detail === key;
      const freq = ev.rrule ? FREQ[(String(ev.rrule).match(/FREQ=(\w+)/) || [])[1]] || "wiederholt" : null;
      const canDel = this._supports(FEATURE_DELETE) && ev.uid;
      const canEdit = ev.uid && (this._supports(FEATURE_UPDATE) || (this._supports(FEATURE_CREATE) && this._supports(FEATURE_DELETE)));
      const cf = (k) => this._confirm === `${k}|${key}`;
      return `<div class="hcp_ev" data-ev="${esc(key)}">
        <span style="width:8px;align-self:stretch;border-radius:4px;background:${this._stripe(ev)};flex:0 0 auto;"></span>
        <div style="flex:1;min-width:0;">
          <div style="font-size:25px;font-weight:600;display:flex;align-items:center;gap:10px;"><span>${esc(this._label(ev))}</span>${this._iconHtml(ev, 28, tg.color)}${PRIO[ev.prio] ? `<span style="display:inline-flex;align-items:center;gap:6px;font-size:18px;font-weight:600;color:${PRIO[ev.prio].color};border:1px solid ${this._rgba(PRIO[ev.prio].color, 0.6)};border-radius:999px;padding:2px 12px;">${this._prioHtml(ev, 18)}${PRIO[ev.prio].label}</span>` : ""}${ev.remind ? `<span style="display:inline-flex;align-items:center;gap:6px;font-size:18px;color:${o.muted_color};border:1px solid rgba(255,255,255,0.2);border-radius:999px;padding:2px 12px;">${this._remindHtml(ev, 18)}${REMIND[ev.remind].label}${ev.ansage ? `<ha-icon icon="mdi:bullhorn-outline" style="--mdc-icon-size:18px;margin-left:4px;"></ha-icon>` : ""}</span>` : ""}</div>
          <div style="font-size:20px;color:${o.muted_color};margin-top:3px;display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center;">
            <span>${dateTxt}${time}</span>
            ${ev.tags.map((t) => `<span style="display:inline-flex;align-items:center;gap:6px;"><span class="hcp_dot" style="background:${this._tag(t).color};width:11px;height:11px;"></span>${esc(t)}</span>`).join("")}
            ${freq ? `<span><ha-icon icon="mdi:repeat" style="--mdc-icon-size:18px;vertical-align:-3px;"></ha-icon> ${freq}</span>` : ""}
            ${ev.location ? `<span>· ${esc(ev.location)}</span>` : ""}
          </div>
          ${
            open
              ? `<div style="margin-top:12px;">
              ${ev.note ? `<div style="font-size:21px;white-space:pre-wrap;margin-bottom:12px;">${esc(ev.note)}</div>` : ""}
              ${ev.ansage ? `<div style="font-size:21px;color:${o.muted_color};margin-bottom:12px;display:flex;gap:10px;align-items:flex-start;"><ha-icon icon="mdi:bullhorn-outline" style="--mdc-icon-size:22px;flex:0 0 auto;"></ha-icon><span>Ansage: „${esc(ev.ansage)}“</span></div>` : ""}
              ${canEdit ? `<div style="margin-bottom:12px;"><button class="hcp_btn primary" data-edit="${esc(key)}"><ha-icon icon="mdi:pencil" style="--mdc-icon-size:24px;"></ha-icon>${ev.rrule ? (ev.birthday ? "Geburtstag bearbeiten" : "Bearbeiten (auch Serie)") : "Bearbeiten"}</button></div>` : ""}
              ${
                canDel
                  ? `<div style="display:flex;gap:12px;flex-wrap:wrap;">${
                      ev.rrule && ev.recurrence_id
                        ? `<button class="hcp_btn ${cf("one") ? "warn" : ""}" data-del="one|${esc(key)}">${cf("one") ? "Wirklich nur diesen löschen?" : "Nur diesen löschen"}</button>
                         <button class="hcp_btn ${cf("all") ? "warn" : ""}" data-del="all|${esc(key)}">${cf("all") ? "Wirklich ganze Serie löschen?" : "Ganze Serie löschen"}</button>`
                        : `<button class="hcp_btn ${cf("all") ? "warn" : ""}" data-del="all|${esc(key)}">${cf("all") ? "Wirklich löschen?" : "Löschen"}</button>`
                    }</div>`
                  : `<div style="font-size:19px;color:${o.muted_color};">Löschen ist bei diesem Kalender nicht möglich.</div>`
              }
            </div>`
              : ""
          }
        </div>
      </div>`;
    }

    // rechte Spalte der Monatsansicht: Suchfeld, darunter Tag + "Demnächst"
    // oder - während gesucht wird - die Treffer
    _listHtml(canCreate) {
      const o = this._o;
      return `
        <div class="hcp_search">
          <ha-icon icon="mdi:magnify" style="--mdc-icon-size:28px;color:${o.muted_color};"></ha-icon>
          <input data-search value="${esc(this._q || "")}" placeholder="Termine suchen, z.B. Schularbeit">
          ${this._q ? `<span data-k="qclear" style="cursor:pointer;display:inline-flex;"><ha-icon icon="mdi:close-circle" style="--mdc-icon-size:28px;color:${o.muted_color};"></ha-icon></span>` : ""}
        </div>
        <div data-searchres style="display:flex;flex-direction:column;flex:1;min-height:0;">${this._q && this._q.trim().length >= 2 ? this._searchResultsHtml() : this._dayListHtml(canCreate)}</div>
        ${canCreate ? "" : `<div style="font-size:19px;color:${o.muted_color};margin-top:12px;">Der Kalender ist schreibgeschützt. Für neue Termine in der Google-Integration „Lesen/Schreiben“ einstellen und neu anmelden.</div>`}`;
    }

    _dayListHtml(canCreate) {
      const o = this._o;
      const d = parseYmd(this._sel);
      const today = ymd(new Date());
      const label = this._sel === today ? "Heute" : this._sel === ymd(addDays(new Date(), 1)) ? "Morgen" : DAYS_LONG[d.getDay()];
      const dayEvs = this._onDay(this._sel);
      const selWx = this._wx && this._wx[this._sel];
      const upcoming = this._visible()
        .filter((ev) => ev.s >= addDays(d, 1))
        .slice(0, 14);
      return `
        <div style="display:flex;align-items:baseline;gap:14px;margin-bottom:6px;">
          <span style="font-size:32px;font-weight:600;">${label}</span>
          <span style="font-size:24px;color:${o.muted_color};white-space:nowrap;">${d.getDate()}. ${MONTHS[d.getMonth()]}</span>
          ${selWx ? `<span style="display:inline-flex;align-items:center;gap:6px;font-size:22px;color:${o.muted_color};white-space:nowrap;"><ha-icon icon="${WX_ICON[selWx.condition] || "mdi:weather-cloudy"}" style="--mdc-icon-size:30px;color:${wxColor(selWx.condition)};"></ha-icon>${selWx.hi != null ? selWx.hi + "°" : ""}${selWx.lo != null ? " / " + selWx.lo + "°" : ""}</span>` : ""}
          <span style="flex:1;"></span>
          ${canCreate ? `<button class="hcp_btn" data-k="newday"><ha-icon icon="mdi:plus" style="--mdc-icon-size:24px;"></ha-icon>neu</button>` : ""}
        </div>
        <div class="hcp_scroll" data-sk="list" style="flex:1;">
          ${this._error ? `<div style="font-size:22px;color:#F09595;padding:16px 0;">${esc(this._error)}</div>` : ""}
          ${this._loading && !this._events.length ? `<div style="font-size:22px;color:${o.muted_color};padding:16px 0;">Lädt …</div>` : ""}
          ${this._ftLine(d)}
          ${this._schoolLines(d, this._sel === today)}
          ${dayEvs.length ? dayEvs.map((ev) => this._evHtml(ev, false)).join("") : `<div style="font-size:22px;color:${o.muted_color};padding:16px 4px;border-top:1px solid rgba(255,255,255,0.08);">Keine Termine an diesem Tag.</div>`}
          <div style="font-size:24px;font-weight:600;margin:30px 0 4px 0;">Demnächst${this._filter ? ` · ${esc(this._filter)}` : ""}</div>
          ${upcoming.length ? upcoming.map((ev) => this._evHtml(ev, true)).join("") : `<div style="font-size:21px;color:${o.muted_color};padding:12px 4px;">Keine weiteren Termine.</div>`}
        </div>`;
    }

    // ---------- Suche ----------
    // Termine von einem Jahr zurück bis gut ein Jahr voraus einmal laden und
    // dann lokal durchsuchen (nach Speichern/Löschen neu)
    async _fetchSearch() {
      if (this._searchBusy || !this._hass) return;
      this._searchBusy = true;
      const t0 = new Date();
      try {
        const res = await this._hass.callApi("GET", `calendars/${this._o.entity}?start=${encodeURIComponent(addDays(t0, -366).toISOString())}&end=${encodeURIComponent(addDays(t0, 430).toISOString())}`);
        this._searchAll = (res || []).map((e) => this._norm(e)).filter(Boolean).sort((x, y) => x.s - y.s);
      } catch (err) {
        this._searchAll = [];
      }
      this._searchBusy = false;
      this._updateSearch();
    }
    _updateSearch() {
      const box = this.querySelector("[data-searchres]");
      if (!box) return;
      box.innerHTML = this._q && this._q.trim().length >= 2 ? this._searchResultsHtml() : this._dayListHtml(this._supports(FEATURE_CREATE));
    }
    _searchResultsHtml() {
      const o = this._o;
      if (!this._searchAll) {
        this._fetchSearch();
        return `<div style="font-size:22px;color:${o.muted_color};padding:16px 4px;">Sucht …</div>`;
      }
      const words = this._q.trim().toLowerCase().split(/\s+/);
      const now = new Date();
      const seen = new Set();
      const hits = this._searchAll.filter((ev) => {
        const hay = `${ev.summary} ${ev.note} ${ev.location} ${ev.tags.join(" ")}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
        if (this._filter && !ev.tags.includes(this._filter)) return false;
        // Serien nur einmal (nächster Termin, sonst der letzte)
        if (ev.rrule && ev.uid) {
          if (seen.has(ev.uid)) return false;
          const next = this._searchAll.find((x) => x.uid === ev.uid && x.e > now);
          if (next && next !== ev) return false;
          seen.add(ev.uid);
        }
        return true;
      });
      const future = hits.filter((ev) => ev.e > now);
      const past = hits.filter((ev) => ev.e <= now).reverse();
      const head = (t, n) => `<div style="font-size:22px;font-weight:600;margin:18px 0 4px 0;">${t} <span style="color:${o.muted_color};font-weight:400;">(${n})</span></div>`;
      return `<div class="hcp_scroll" data-sk="search" style="flex:1;">
        ${hits.length ? "" : `<div style="font-size:22px;color:${o.muted_color};padding:16px 4px;">Keine Treffer für „${esc(this._q.trim())}“.</div>`}
        ${future.length ? head("Kommend", future.length) + future.map((ev) => this._evHtml(ev, true)).join("") : ""}
        ${past.length ? head("Vergangen", past.length) + past.map((ev) => this._evHtml(ev, true)).join("") : ""}
      </div>`;
    }
    _findEv(key) {
      return this._events.find((e) => this._evKey(e) === key) || (this._searchAll || []).find((e) => this._evKey(e) === key);
    }

    // Termin-Fenster (Familien-Ansicht): Details, Bearbeiten, Löschen
    _evModalHtml() {
      const o = this._o;
      const ev = this._findEv(this._evModal);
      if (!ev) return "";
      return `<div class="hcp_pk" data-k="evbg"><div class="hcp_pkbox" style="width:900px;max-width:90%;">
        <div style="display:flex;align-items:center;margin-bottom:6px;">
          <span style="font-size:22px;color:${o.muted_color};flex:1;">${DAYS_LONG[ev.s.getDay()]}, ${ev.s.getDate()}. ${MONTHS[ev.s.getMonth()]} ${ev.s.getFullYear()}</span>
          <span data-k="evclose" style="cursor:pointer;display:inline-flex;"><ha-icon icon="mdi:close" style="--mdc-icon-size:40px;color:${o.muted_color};"></ha-icon></span>
        </div>
        ${this._evHtml(ev, false)}
      </div></div>`;
    }

    _formHtml() {
      const o = this._o;
      const f = this._form;
      const isBday = f.kind === "birthday";
      const seg = (k, opts) => `<span class="hcp_seg">${opts.map(([v, t]) => `<button class="${f[k] === v ? "on" : ""}" data-f="${k}|${v}">${t}</button>`).join("")}</span>`;
      const field = (pk, icon, txt, empty, w) => `<div class="hcp_field" data-pick="${pk}" style="width:${w}px;"><ha-icon icon="${icon}" style="--mdc-icon-size:26px;color:${o.muted_color};"></ha-icon><span style="flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;${empty ? `color:${o.muted_color};` : ""}">${txt}</span><ha-icon icon="mdi:chevron-down" style="--mdc-icon-size:24px;color:${o.muted_color};"></ha-icon></div>`;
      const cap = (t) => `<span style="font-size:18px;color:${o.muted_color};margin:0 4px 0 10px;">${t}</span>`;
      // eine Zeile: Beschriftung links (feste Breite), Bedienelemente rechts
      const row = (icon, label, content) => `<div class="hcp_frow2"><div class="hcp_flbl"><ha-icon icon="${icon}" style="--mdc-icon-size:24px;"></ha-icon>${label}</div><div class="hcp_fctl">${content}</div></div>`;
      const group = (t) => `<div class="hcp_fgrp">${t}</div>`;
      const tag = (attr, on, color, body, extra = "") => `<span class="hcp_tag" ${attr} style="${on ? `background:${this._rgba(color, 0.3)};border-color:${color};font-weight:600;` : ""}${extra}">${body}</span>`;

      const rows = [];
      // ---- Für wen (zuerst) ----
      rows.push(group("Für wen"));
      rows.push(row("mdi:account-multiple-outline", "Person(en)", o.tags.map((t) => tag(`data-tagsel="${esc(t.name)}"`, f.tags.includes(t.name), t.color, `<span class="hcp_dot" style="background:${t.color};"></span>${esc(t.name)}`)).join("") + cap("mehrere möglich")));
      // ---- Was ----
      rows.push(group("Was"));
      rows.push(row(isBday ? "mdi:cake-variant-outline" : "mdi:format-title", isBday ? "Name" : "Titel", `<input class="hcp_in" data-in="summary" value="${esc(f.summary)}" placeholder="${isBday ? "z.B. Oma, Max …" : "Titel eingeben oder Vorlage antippen"}">`));
      if (!isBday) {
        rows.push(
          row(
            "mdi:lightning-bolt-outline",
            "Vorlagen",
            `<div class="hcp_pgrid">${o.title_presets
              .map((p) => {
                const ic = this._icon({ summary: p });
                return tag(`data-preset="${esc(p)}"`, f.summary === p, o.accent_color, `${ic ? `<ha-icon icon="${ic}" style="--mdc-icon-size:20px;color:${o.muted_color};flex:0 0 auto;"></ha-icon>` : ""}<span class="hcp_ptxt">${esc(p)}</span>`, "padding:8px 14px;font-size:19px;gap:8px;");
              })
              .join("")}</div>`
          )
        );
        (o.person_presets || []).forEach((g, gi) => {
          // Dienste nur zeigen, wenn die Person ausgewählt ist
          if (!f.tags.includes(g.tag)) return;
          const c = this._tag(g.tag).color;
          rows.push(
            row(
              "mdi:briefcase-clock-outline",
              `${esc(g.label)} ${esc(g.tag)}`,
              `<div class="hcp_pgrid">${g.items
                .map((it, ii) => {
                  const on = f.summary === it.title && f.tags.includes(g.tag);
                  return tag(`data-spreset="${gi}|${ii}"`, on, c, `<b>${it.title}</b>${it.from ? `<span style="font-size:16px;color:${o.muted_color};">${esc(it.from)}–${esc(it.to || "")}</span>` : ""}`, `padding:8px 14px;font-size:19px;gap:10px;${on ? "" : `border-color:${this._rgba(c, 0.45)};`}`);
                })
                .join("")}</div>`
            )
          );
        });
      }
      if (!isBday) rows.push(row("mdi:alert-circle-outline", "Wichtigkeit", seg("prio", [[0, "normal"], [1, `<ha-icon icon="${PRIO[1].icon}" style="--mdc-icon-size:22px;color:${PRIO[1].color};"></ha-icon>wichtig`], [2, `<ha-icon icon="${PRIO[2].icon}" style="--mdc-icon-size:22px;color:${PRIO[2].color};"></ha-icon>sehr wichtig`]])));

      // ---- Wann ----
      rows.push(group("Wann"));
      if (isBday) {
        rows.push(row("mdi:calendar-heart", "Geburtsdatum", field("born", "mdi:cake-variant-outline", f.born ? dateLong(f.born, false) : "Geburtsdatum wählen", !f.born, 460) + cap("mit Jahr – daraus wird das Alter errechnet; jährlich, ganztägig")));
      } else {
        rows.push(row("mdi:clock-outline", "Dauer", seg("allDay", [[true, "ganztägig"], [false, "mit Uhrzeit"]])));
        rows.push(
          row(
            "mdi:calendar",
            "Datum",
            field("date", "mdi:calendar", dateLong(f.date), false, 460) +
              (f.allDay
                ? cap("bis") + field("dateEnd", "mdi:calendar-end", f.dateEnd ? dateLong(f.dateEnd) : "eintägig", !f.dateEnd, 460)
                : cap("von") + field("from", "mdi:clock-outline", f.from, false, 200) + cap("bis") + field("to", "mdi:clock-end", f.to, false, 200))
          )
        );
        if (!(f.edit && f.edit.series && f.scope === "one"))
          rows.push(
            row(
              "mdi:repeat",
              "Wiederholung",
              seg("freq", [["", "keine"], ["DAILY", "täglich"], ["WEEKLY", "wöchentlich"], ["MONTHLY", "monatlich"], ["YEARLY", "jährlich"]]) +
                (f.freq ? cap("endet am") + field("until", "mdi:calendar-remove-outline", f.until ? dateLong(f.until) : "nie", !f.until, 400) : "")
            )
          );
        // ganztägig gibt es kein "1 Std. vorher" (dann wie "Morgen")
        const rOpts = [["", "keine"]].concat(Object.entries(REMIND).filter(([k]) => !(f.allDay && k === "stunde")).map(([k, r]) => [k, r.seg]));
        if (f.allDay && f.remind === "stunde") f.remind = "morgen";
        rows.push(row(REMIND_ICON, "Erinnerung", seg("remind", rOpts) + cap("großes Fenster am Tablet und TV, bleibt bis „Erledigt“")));
        // Ansage gibt es nur zusammen mit einer Erinnerung
        if (f.remind) rows.push(row("mdi:bullhorn-outline", "Ansage", `<input class="hcp_in" data-in="ansage" value="${esc(f.ansage || "")}" placeholder="optional – wird einmal angesagt, wenn die Erinnerung kommt">`));
      }

      // ---- Details ----
      rows.push(group("Details"));
      // Ort und Notiz in einer Zeile - so passt das Formular ohne Scrollen auf den Bildschirm
      rows.push(row("mdi:text-box-outline", "Ort · Notiz", `<div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);gap:12px;width:100%;"><input class="hcp_in" data-in="location" value="${esc(f.location)}" placeholder="Ort (optional)"><input class="hcp_in" data-in="description" value="${esc(f.description)}" placeholder="Notiz (optional)"></div>`));

      const title = f.edit ? (isBday ? "Geburtstag bearbeiten" : "Termin bearbeiten") : isBday ? "Neuer Geburtstag" : "Neuer Termin";
      return `
        <div style="display:flex;align-items:center;gap:20px;flex-wrap:wrap;margin-bottom:10px;">
          <span style="font-size:32px;font-weight:600;">${title}</span>
          ${f.edit ? "" : seg("kind", [["event", "Termin"], ["birthday", `<ha-icon icon="mdi:cake-variant" style="--mdc-icon-size:22px;"></ha-icon>Geburtstag`]])}
          <span style="flex:1;"></span>
          ${
            f.edit && f.edit.series && !isBday
              ? `<span style="display:inline-flex;align-items:center;gap:12px;"><ha-icon icon="mdi:repeat" style="--mdc-icon-size:24px;color:${o.muted_color};"></ha-icon><span style="font-size:20px;color:${o.muted_color};">Serie – ändern für</span>${seg("scope", [["one", "nur diesen"], ["future", "diesen und folgende"]])}</span>`
              : f.edit && isBday
                ? `<span style="font-size:19px;color:${o.muted_color};">Änderungen gelten für alle Jahre.</span>`
                : ""
          }
        </div>
        <div class="hcp_scroll" style="flex:1;padding-right:12px;">
          <div>${rows.join("")}</div>
          ${f.error ? `<div style="font-size:21px;color:#F09595;margin-top:16px;">${esc(f.error)}</div>` : ""}
        </div>
        <div style="display:flex;gap:16px;justify-content:flex-end;margin-top:16px;padding-top:16px;border-top:1px solid rgba(255,255,255,0.08);">
          <button class="hcp_btn" data-k="cancel" style="min-width:220px;padding:16px;">Abbrechen</button>
          <button class="hcp_btn" data-k="save" style="min-width:260px;border-color:${o.accent_color};padding:16px;font-size:24px;">${f.busy === "stay" ? "Speichert …" : "Speichern"}</button>
          <button class="hcp_btn primary" data-k="saveback" style="min-width:340px;padding:16px;font-size:24px;"><ha-icon icon="mdi:calendar-today" style="--mdc-icon-size:26px;"></ha-icon>${f.busy === "back" ? "Speichert …" : "Speichern & zurück"}</button>
        </div>`;
    }

    // Auswahl-Fenster: Datum (Monatsblatt, Jahr schnell blätterbar) oder
    // Uhrzeit (Stunden 00-23, Minuten in 5er-Schritten)
    _pickerHtml() {
      const o = this._o;
      const p = this._picker;
      if (p.type === "time") {
        const [h, mi] = p.value.split(":").map(Number);
        const hours = Array.from({ length: 24 }, (_, i) => `<div class="hcp_cell ${i === h ? "on" : ""}" data-ph="${i}" style="height:76px;">${pad(i)}</div>`).join("");
        const mins = Array.from({ length: 12 }, (_, i) => i * 5)
          .map((m) => `<div class="hcp_cell ${m === mi ? "on" : ""}" data-pm="${m}" style="height:76px;">${pad(m)}</div>`)
          .join("");
        return `<div class="hcp_pk" data-k="pkbg"><div class="hcp_pkbox" style="width:980px;">
          <div style="display:flex;align-items:baseline;gap:20px;margin-bottom:18px;"><span style="font-size:30px;font-weight:600;flex:1;">${esc(p.title)}</span><span style="font-size:64px;font-weight:600;font-variant-numeric:tabular-nums;">${pad(h)}:${pad(mi)}</span></div>
          <div style="font-size:20px;color:${o.muted_color};margin-bottom:8px;">Stunde</div>
          <div style="display:grid;grid-template-columns:repeat(8,1fr);gap:8px;">${hours}</div>
          <div style="font-size:20px;color:${o.muted_color};margin:18px 0 8px 0;">Minute</div>
          <div style="display:grid;grid-template-columns:repeat(6,1fr);gap:8px;">${mins}</div>
          <div style="display:flex;gap:16px;margin-top:26px;"><button class="hcp_btn" data-k="pkcancel" style="flex:1;padding:16px;">Abbrechen</button><button class="hcp_btn primary" data-k="pkok" style="flex:2;padding:16px;font-size:24px;">Übernehmen</button></div>
        </div></div>`;
      }
      // Datum
      const sel = p.value ? parseYmd(p.value) : null;
      const view = p.view; // erster Tag des angezeigten Monats
      const first = new Date(view.getFullYear(), view.getMonth(), 1);
      const lead = (first.getDay() + 6) % 7;
      const start = addDays(first, -lead);
      const cells = [];
      for (let i = 0; i < 42; i++) {
        const d = addDays(start, i);
        const on = sel && ymd(d) === ymd(sel);
        cells.push(`<div class="hcp_cell ${on ? "on" : ""} ${d.getMonth() !== view.getMonth() ? "out" : ""}" data-pd="${ymd(d)}" style="height:74px;">${d.getDate()}</div>`);
      }
      const yb = (n, t) => `<button class="hcp_btn" data-py="${n}" style="padding:8px 16px;">${t}</button>`;
      return `<div class="hcp_pk" data-k="pkbg"><div class="hcp_pkbox" style="width:860px;">
        <div style="display:flex;align-items:baseline;gap:16px;margin-bottom:14px;"><span style="font-size:30px;font-weight:600;flex:1;">${esc(p.title)}</span><span style="font-size:26px;color:${o.muted_color};">${p.value ? dateLong(p.value) : "–"}</span></div>
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;">
          <button class="hcp_btn" data-pmo="-1"><ha-icon icon="mdi:chevron-left" style="--mdc-icon-size:28px;"></ha-icon></button>
          <span style="font-size:30px;font-weight:600;flex:1;text-align:center;">${MONTHS[view.getMonth()]} ${view.getFullYear()}</span>
          <button class="hcp_btn" data-pmo="1"><ha-icon icon="mdi:chevron-right" style="--mdc-icon-size:28px;"></ha-icon></button>
        </div>
        ${p.years ? `<div style="display:flex;gap:8px;justify-content:center;margin-bottom:12px;">${yb(-10, "−10 J.")}${yb(-1, "−1 J.")}${yb(1, "+1 J.")}${yb(10, "+10 J.")}</div>` : ""}
        <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:6px;">${["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((w) => `<div style="text-align:center;font-size:18px;color:${o.muted_color};">${w}</div>`).join("")}${cells.join("")}</div>
        <div style="display:flex;gap:16px;margin-top:24px;">
          ${p.clearable ? `<button class="hcp_btn" data-k="pkclear" style="flex:1;padding:16px;">${esc(p.clearLabel || "leeren")}</button>` : ""}
          <button class="hcp_btn" data-k="pkcancel" style="flex:1;padding:16px;">Abbrechen</button>
          <button class="hcp_btn primary" data-k="pkok" style="flex:2;padding:16px;font-size:24px;">Übernehmen</button>
        </div>
      </div></div>`;
    }

    // ---------- Bedienung ----------
    _wire() {
      const root = this.querySelector(".hcp_wrap");
      if (!root) return;
      root.addEventListener("click", (ev) => this._click(ev));
      root.querySelectorAll("[data-in]").forEach((el) =>
        el.addEventListener("input", () => {
          if (this._form) this._form[el.dataset.in] = el.value;
        })
      );
      const q = root.querySelector("[data-search]");
      if (q)
        q.addEventListener("input", () => {
          this._q = q.value;
          clearTimeout(this._qT);
          this._qT = setTimeout(() => this._updateSearch(), 250);
        });
    }
    _syncForm() {
      if (!this._form) return;
      this.querySelectorAll("[data-in]").forEach((el) => (this._form[el.dataset.in] = el.value));
    }
    // Formular mit einem bestehenden Termin vorbelegen
    _editForm(ev) {
      const f = this._newForm(ymd(ev.s));
      const rr = ev.rrule ? String(ev.rrule) : "";
      const freq = (rr.match(/FREQ=(\w+)/) || [])[1] || "";
      const um = rr.match(/UNTIL=(\d{4})(\d{2})(\d{2})/);
      const until = um ? `${um[1]}-${um[2]}-${um[3]}` : "";
      const bday = ev.birthday && !!ev.born;
      Object.assign(f, {
        kind: bday ? "birthday" : "event",
        summary: bday ? ev.summary.replace(/^geburtstag\s*/i, "") : ev.summary,
        tags: ev.tags.slice(),
        allDay: ev.allDay,
        dateEnd: ev.allDay && ev.e - ev.s > 86400000 * 1.5 ? ymd(addDays(ev.e, -1)) : "",
        from: ev.allDay ? f.from : hm(ev.s),
        to: ev.allDay ? f.to : hm(ev.e),
        freq: FREQ[freq] ? freq : "",
        until,
        born: ev.born || "",
        prio: ev.prio || 0,
        remind: ev.remind || "",
        ansage: ev.ansage || "",
        location: ev.location || "",
        description: ev.note || "",
        scope: "one",
        origRrule: rr,
        origFreq: FREQ[freq] ? freq : "",
        origUntil: until,
        edit: { uid: ev.uid, recurrence_id: ev.recurrence_id, series: !!rr, bday },
      });
      return f;
    }
    // Personen im Formular an/aus; Familie und Allgemein stehen jeweils allein
    _toggleTag(name, onlyAdd) {
      const f = this._form;
      const solo = [this._o.shared_tag, "Allgemein"];
      if (solo.includes(name)) {
        f.tags = [name];
        return;
      }
      let tags = f.tags.filter((t) => !solo.includes(t));
      if (tags.includes(name)) {
        if (!onlyAdd) tags = tags.filter((t) => t !== name);
      } else tags.push(name);
      // Reihenfolge wie in der Auswahl
      const order = this._o.tags.map((t) => t.name);
      tags.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      f.tags = tags.length ? tags : ["Allgemein"];
    }
    _newForm(dateStr) {
      const n = new Date();
      const h = Math.min(22, n.getHours() + 1);
      return { kind: "event", prio: 0, remind: "", ansage: "", summary: "", tags: ["Familie"], allDay: false, date: dateStr, dateEnd: "", from: `${pad(h)}:00`, to: `${pad(h + 1)}:00`, freq: "", until: "", born: "", location: "", description: "", error: null, busy: false };
    }
    _openPicker(kind) {
      const f = this._form;
      const defs = {
        date: { type: "date", title: "Datum", value: f.date },
        dateEnd: { type: "date", title: "Bis (mehrtägig)", value: f.dateEnd || f.date, clearable: true, clearLabel: "eintägig" },
        until: { type: "date", title: "Wiederholung endet am", value: f.until || f.date, clearable: true, clearLabel: "nie" },
        born: { type: "date", title: "Geburtsdatum", value: f.born || `${new Date().getFullYear() - 30}-01-01`, years: true },
        from: { type: "time", title: "Beginn", value: f.from },
        to: { type: "time", title: "Ende", value: f.to },
      };
      const p = Object.assign({ field: kind }, defs[kind]);
      if (p.type === "date") {
        const d = parseYmd(p.value);
        p.view = new Date(d.getFullYear(), d.getMonth(), 1);
      }
      this._picker = p;
      this._render();
    }

    _click(ev) {
      const t = ev.target;
      // --- Auswahl-Fenster ---
      // Stundenplan-Fenster
      if (this._tt) {
        const k = t.closest("[data-k]");
        const tti = t.closest("[data-tti]");
        if (tti) {
          this._tt = { i: Number(tti.dataset.tti), dow: this._tt.dow };
          return this._render();
        }
        if (k && (k.dataset.k === "ttclose" || (k.dataset.k === "ttbg" && t === k))) {
          this._tt = null;
          return this._render();
        }
        return;
      }
      // Termin-Fenster: Hintergrund/X schließt, Bearbeiten/Löschen laufen weiter
      if (this._evModal) {
        const k = t.closest("[data-k]");
        if (k && (k.dataset.k === "evclose" || (k.dataset.k === "evbg" && t === k))) {
          this._evModal = null;
          this._detail = null;
          this._confirm = null;
          return this._render();
        }
        if (!t.closest("[data-edit]") && !t.closest("[data-del]")) return;
      }
      if (this._picker) {
        const p = this._picker;
        const k = t.closest("[data-k]");
        if (k && k.dataset.k === "pkbg" && t === k) {
          this._picker = null;
          return this._render();
        }
        if (k && k.dataset.k === "pkcancel") {
          this._picker = null;
          return this._render();
        }
        if (k && k.dataset.k === "pkclear") {
          this._form[p.field] = "";
          this._picker = null;
          return this._render();
        }
        if (k && k.dataset.k === "pkok") {
          this._form[p.field] = p.value;
          // Ende automatisch nachziehen, wenn der Beginn darüber hinaus geht
          if (p.field === "from" && this._form.to <= p.value) {
            const [h, m] = p.value.split(":").map(Number);
            this._form.to = `${pad(Math.min(23, h + 1))}:${pad(m)}`;
          }
          if (p.field === "date" && this._form.dateEnd && this._form.dateEnd < p.value) this._form.dateEnd = "";
          this._picker = null;
          return this._render();
        }
        const ph = t.closest("[data-ph]"),
          pm = t.closest("[data-pm]"),
          pd = t.closest("[data-pd]"),
          pmo = t.closest("[data-pmo]"),
          py = t.closest("[data-py]");
        if (ph || pm) {
          const [h, m] = p.value.split(":").map(Number);
          p.value = ph ? `${pad(Number(ph.dataset.ph))}:${pad(m)}` : `${pad(h)}:${pad(Number(pm.dataset.pm))}`;
          return this._render();
        }
        if (pd) {
          p.value = pd.dataset.pd;
          const d = parseYmd(p.value);
          p.view = new Date(d.getFullYear(), d.getMonth(), 1);
          return this._render();
        }
        if (pmo || py) {
          const n = pmo ? Number(pmo.dataset.pmo) : Number(py.dataset.py) * 12;
          p.view = new Date(p.view.getFullYear(), p.view.getMonth() + n, 1);
          // gewählten Tag mitnehmen (Geburtsdatum: Jahr schnell ändern)
          if (py && p.value) {
            const d = parseYmd(p.value);
            const nd = new Date(d.getFullYear() + Number(py.dataset.py), d.getMonth(), Math.min(d.getDate(), 28));
            p.value = ymd(nd);
          }
          return this._render();
        }
        return;
      }
      if (t.classList && t.classList.contains("hcp_wrap")) return this.close();
      const k = t.closest("[data-k]");
      const day = t.closest("[data-day]");
      const del = t.closest("[data-del]");
      const f = t.closest("[data-f]");
      const evEl = t.closest("[data-ev]");
      const filt = t.closest("[data-filter]");
      const preset = t.closest("[data-preset]");
      const spreset = t.closest("[data-spreset]");
      if (spreset && this._form) {
        this._syncForm();
        const [gi, ii] = spreset.dataset.spreset.split("|").map(Number);
        const g = this._o.person_presets[gi];
        const it = g && g.items[ii];
        if (it) {
          Object.assign(this._form, { summary: it.title, tags: [g.tag] });
          if (it.from) Object.assign(this._form, { allDay: false, from: it.from, to: it.to || it.from });
          else Object.assign(this._form, { allDay: true, dateEnd: "" });
        }
        return this._render();
      }
      const tagsel = t.closest("[data-tagsel]");
      const pick = t.closest("[data-pick]");
      const viewBtn = t.closest("[data-view]");
      const editBtn = t.closest("[data-edit]");
      if (editBtn) {
        const ev = this._findEv(editBtn.dataset.edit);
        if (ev) {
          this._evModal = null;
          this._form = this._editForm(ev);
          this._sel = ymd(ev.s);
          this._confirm = null;
          return this._render();
        }
      }
      const tev = t.closest("[data-tev]");
      const cell = t.closest("[data-cell]");
      const mday = t.closest("[data-mday]");
      if (viewBtn) {
        this._syncForm();
        this._view = viewBtn.dataset.view;
        this._cell = null;
        if (this._view === "family") this._scrollTo = this._sel;
        return this._render();
      }
      const ttBtn = t.closest("[data-ttbtn]");
      if (ttBtn) {
        this._syncForm();
        const n = new Date().getDay();
        this._tt = { i: Number(ttBtn.dataset.ttbtn), dow: n >= 1 && n <= 5 ? n : 1 };
        return this._render();
      }
      const ttEl = t.closest("[data-tt]");
      if (ttEl) {
        const [i, dow] = ttEl.dataset.tt.split("|").map(Number);
        this._tt = { i, dow };
        return this._render();
      }
      if (tev) {
        // Termin in der Tabelle: Fenster mit Details öffnen
        this._sel = tev.dataset.tday;
        this._evModal = tev.dataset.tev;
        this._detail = tev.dataset.tev;
        this._confirm = null;
        this._cell = null;
        return this._render();
      }
      if (cell) {
        const [cd, ct] = cell.dataset.cell.split("|");
        if (this._form) {
          this._syncForm();
          if (this._form.kind !== "birthday") this._form.date = cd;
          this._toggleTag(ct, true);
          this._sel = cd;
          return this._render();
        }
        if (this._cell === cell.dataset.cell && this._supports(FEATURE_CREATE)) {
          this._form = this._newForm(cd);
          this._form.tags = [ct];
          this._cell = null;
          return this._render();
        }
        this._cell = cell.dataset.cell;
        this._sel = cd;
        this._detail = null;
        return this._render();
      }
      if (mday) {
        this._sel = mday.dataset.mday;
        this._detail = null;
        this._cell = null;
        this._scrollTo = this._sel;
        if (this._form && this._form.kind !== "birthday") {
          this._syncForm();
          this._form.date = this._sel;
        }
        return this._render();
      }
      if (filt) {
        this._filter = filt.dataset.filter || null;
        return this._render();
      }
      if (pick && this._form) {
        this._syncForm();
        return this._openPicker(pick.dataset.pick);
      }
      if (preset && this._form) {
        this._syncForm();
        this._form.summary = preset.dataset.preset;
        if (/jahrestag|weihnachten/i.test(preset.dataset.preset)) Object.assign(this._form, { allDay: true, freq: "YEARLY" });
        if (/urlaub|müll/i.test(preset.dataset.preset)) this._form.allDay = true;
        if (/müll|gelber sack|altpapier/i.test(preset.dataset.preset)) this._form.remind = "vorabend";
        return this._render();
      }
      if (tagsel && this._form) {
        this._syncForm();
        this._toggleTag(tagsel.dataset.tagsel);
        return this._render();
      }
      if (k) {
        const key = k.dataset.k;
        if (key === "close") return this.close();
        if (key === "qclear") {
          this._q = "";
          return this._render();
        }
        if (key === "tt") {
          this._syncForm();
          const n = new Date().getDay();
          this._tt = { i: 0, dow: n >= 1 && n <= 5 ? n : 1 };
          return this._render();
        }
        if (key === "wx") {
          this._syncForm();
          this._wxOpen = !this._wxOpen;
          this._render();
          this._loadWeather();
          return;
        }
        if (key === "prev" || key === "next" || key === "today") {
          this._syncForm();
          this._offset = key === "today" ? 0 : this._offset + (key === "next" ? 1 : -1);
          this._cell = null;
          this._miniM = null;
          if (key === "today") this._sel = ymd(new Date());
          else if (this._view === "family") {
            // in der Familien-Ansicht den 1. des Monats wählen
            const n = new Date();
            this._sel = ymd(new Date(n.getFullYear(), n.getMonth() + this._offset, 1));
          }
          this._scrollTo = key === "today" ? this._sel : "top";
          this._render();
          this._load();
          return;
        }
        if (key === "new" || key === "newday") {
          this._form = this._newForm(this._sel || ymd(new Date()));
          return this._render();
        }
        if (key === "cancel") {
          this._form = null;
          return this._render();
        }
        if (key === "save") return this._save(false);
        if (key === "saveback") return this._save(true);
      }
      if (f && this._form) {
        this._syncForm();
        const [fk, fv] = f.dataset.f.split("|");
        this._form[fk] = fk === "allDay" ? fv === "true" : fk === "prio" ? Number(fv) : fv;
        return this._render();
      }
      if (del) return this._delete(del.dataset.del);
      if (day) {
        this._sel = day.dataset.day;
        this._detail = null;
        this._cell = null;
        if (this._form && this._form.kind !== "birthday") {
          // im Formular: Tag antippen = Datum übernehmen
          this._syncForm();
          this._form.date = day.dataset.day;
        }
        return this._render();
      }
      if (evEl && !t.closest("button")) {
        this._detail = this._detail === evEl.dataset.ev ? null : evEl.dataset.ev;
        this._confirm = null;
        return this._render();
      }
    }

    async _save(back) {
      this._syncForm();
      const f = this._form;
      if (f.busy) return;
      f.error = null;
      const isBday = f.kind === "birthday";
      const name = f.summary.trim();
      if (!name) {
        f.error = isBday ? "Bitte eingeben, wer Geburtstag hat." : "Bitte einen Titel eingeben.";
        return this._render();
      }
      const lines = [];
      const forTags = f.tags.filter((t) => t !== "Allgemein");
      if (forTags.length) lines.push(`Für: ${forTags.join(", ")}`);
      const event = {};
      if (isBday) {
        if (!f.born) {
          f.error = "Bitte das Geburtsdatum wählen.";
          return this._render();
        }
        const b = parseYmd(f.born);
        event.summary = /^geburtstag/i.test(name) ? name : `Geburtstag ${name}`;
        // jährlich ab dem Geburtstag - so stimmt das Alter in jedem Jahr
        event.dtstart = f.born;
        event.dtend = ymd(addDays(b, 1));
        event.rrule = "FREQ=YEARLY";
        lines.push(`Geboren: ${pad(b.getDate())}.${pad(b.getMonth() + 1)}.${b.getFullYear()}`);
      } else {
        event.summary = name;
        if (f.allDay) {
          const endDate = f.dateEnd && f.dateEnd >= f.date ? f.dateEnd : f.date;
          event.dtstart = f.date;
          event.dtend = ymd(addDays(parseYmd(endDate), 1)); // Ende ist bei ganztägig "exklusiv"
        } else {
          const endDay = f.to <= f.from ? ymd(addDays(parseYmd(f.date), 1)) : f.date;
          event.dtstart = isoLocal(f.date, f.from);
          event.dtend = isoLocal(endDay, f.to);
        }
        if (f.freq) {
          let rr = `FREQ=${f.freq}`;
          if (f.until) {
            if (f.allDay) rr += `;UNTIL=${f.until.replace(/-/g, "")}`;
            else {
              const u = new Date(`${f.until}T23:59:59`);
              rr += `;UNTIL=${u.getUTCFullYear()}${pad(u.getUTCMonth() + 1)}${pad(u.getUTCDate())}T${pad(u.getUTCHours())}${pad(u.getUTCMinutes())}${pad(u.getUTCSeconds())}Z`;
            }
          }
          event.rrule = rr;
          // unveränderte Wiederholung: Original-Regel behalten (z.B. BYDAY, COUNT)
          if (f.edit && f.origRrule && f.freq === f.origFreq && f.until === f.origUntil) event.rrule = f.origRrule;
        }
        if (f.edit && f.edit.series && f.scope === "one") delete event.rrule;
      }
      if (!isBday && PRIO[f.prio]) lines.push(`Wichtigkeit: ${PRIO[f.prio].label}`);
      if (!isBday && REMIND[f.remind]) lines.push(`Erinnerung: ${REMIND[f.allDay && f.remind === "stunde" ? "morgen" : f.remind].label}`);
      if (!isBday && REMIND[f.remind] && (f.ansage || "").trim()) lines.push(`Ansage: ${f.ansage.replace(/\s+/g, " ").trim()}`);
      if (f.description.trim()) lines.push(f.description.trim());
      if (lines.length) event.description = lines.join("\n");
      if (f.location.trim()) event.location = f.location.trim();
      f.busy = back ? "back" : "stay";
      this._render();
      try {
        if (f.edit) await this._applyEdit(f, event);
        else await this._hass.callWS({ type: "calendar/event/create", entity_id: this._o.entity, event });
        // zum (nächsten) Termin springen
        let target = parseYmd(event.dtstart.slice(0, 10));
        if (isBday) {
          const n = new Date();
          target = new Date(n.getFullYear(), target.getMonth(), target.getDate());
          if (target < new Date(n.getFullYear(), n.getMonth(), n.getDate())) target = new Date(n.getFullYear() + 1, target.getMonth(), target.getDate());
        }
        if (back) {
          // zurück zum heutigen Tag
          this._sel = ymd(new Date());
          this._offset = 0;
        } else {
          this._sel = ymd(target);
          const n = new Date();
          const diff = (target.getFullYear() - n.getFullYear()) * 12 + target.getMonth() - n.getMonth();
          if (diff < this._offset || diff > this._offset + 1) this._offset = diff;
        }
        this._miniM = null;
        this._detail = null;
        this._scrollTo = this._sel;
        this._form = null;
        this._render();
        await this._load();
        if (this._o.onChange) this._o.onChange();
      } catch (err) {
        f.busy = false;
        f.error = `Speichern fehlgeschlagen: ${(err && err.message) || err}`;
        this._render();
      }
    }

    // Bearbeiten: direkt über calendar/event/update, wenn der Kalender das kann;
    // sonst neu anlegen und danach den alten Termin (bzw. Serienteil) löschen
    async _applyEdit(f, event) {
      const ed = f.edit;
      const ref = { uid: ed.uid };
      if (ed.series && !ed.bday && ed.recurrence_id) {
        ref.recurrence_id = ed.recurrence_id;
        if (f.scope === "future") ref.recurrence_range = "THISANDFUTURE";
      }
      if (this._supports(FEATURE_UPDATE)) {
        await this._hass.callWS(Object.assign({ type: "calendar/event/update", entity_id: this._o.entity, event }, ref));
        return;
      }
      await this._hass.callWS({ type: "calendar/event/create", entity_id: this._o.entity, event });
      await this._hass.callWS(Object.assign({ type: "calendar/event/delete", entity_id: this._o.entity }, ref));
    }

    async _delete(spec) {
      const i = spec.indexOf("|");
      const mode = spec.slice(0, i),
        key = spec.slice(i + 1);
      if (this._confirm !== `${mode}|${key}`) {
        this._confirm = `${mode}|${key}`;
        clearTimeout(this._confT);
        this._confT = setTimeout(() => {
          this._confirm = null;
          this._render();
        }, 4000);
        return this._render();
      }
      this._confirm = null;
      const ev = this._findEv(key);
      if (!ev) return;
      const msg = { type: "calendar/event/delete", entity_id: this._o.entity, uid: ev.uid };
      if (mode === "one" && ev.recurrence_id) msg.recurrence_id = ev.recurrence_id;
      try {
        await this._hass.callWS(msg);
        this._detail = null;
        this._evModal = null;
        await this._load();
        if (this._o.onChange) this._o.onChange();
      } catch (err) {
        this._error = `Löschen fehlgeschlagen: ${(err && err.message) || err}`;
        this._render();
      }
    }
  }

  // Symbol und Personen (Name, Farbe) zu einem Termin - für das
  // Erinnerungsfenster in ha-nav-modern.js
  HaCalendarPopup.lookFor = (title, fuer) => {
    const o = lastOpts || { icons: [], tags: DEFAULT_TAGS };
    const icons = (o.icons || []).map((x) => [new RegExp(x.match, "i"), x.icon]).concat(DEFAULT_ICONS);
    const t = String(title || "");
    const hit = /geburtstag|birthday/i.test(t) ? [null, "mdi:cake-variant"] : icons.find(([re]) => re.test(t));
    const people = String(fuer || "")
      .split(/\s*(?:,|;|\+|&|\bund\b)\s*/i)
      .map((x) => x.trim())
      .filter((x) => x && x !== "Allgemein")
      .map((n) => [n, ((o.tags || DEFAULT_TAGS).find((g) => g.name === n) || {}).color || "#9AA0A8"]);
    return { icon: hit ? hit[1] : null, color: people.length ? people[0][1] : null, people };
  };
  customElements.define("ha-calendar-popup", HaCalendarPopup);
})();