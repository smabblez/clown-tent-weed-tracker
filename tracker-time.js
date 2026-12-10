(function () {
  "use strict";
  const zone = "America/Chicago";
  const formatter = options => new Intl.DateTimeFormat("en-US", {timeZone:zone, ...options});
  const display = formatter({month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"});
  const shortDay = formatter({month:"short",day:"numeric"});
  const weekDay = formatter({month:"short",day:"numeric",year:"numeric"});
  const numeric = formatter({year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  const wallPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
  const choices = new WeakMap();

  function instant(value) {
    // Never allow the browser to assign its own timezone to a clock reading.
    if (value == null || value === "" || (typeof value === "string" && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value))) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  function civilParts(date) {
    const parts = {};
    for (const part of numeric.formatToParts(date)) if (part.type !== "literal") parts[part.type] = part.value;
    return parts;
  }
  function civilEpoch(year,month,day,hour,minute,second,millisecond) {
    const utc = new Date(0);
    utc.setUTCFullYear(year, month - 1, day);
    utc.setUTCHours(hour, minute, second, millisecond);
    return utc.getTime();
  }
  function wallEpoch(value) {
    const match = wallPattern.exec(value);
    if (!match) return NaN;
    const [,year,month,day,hour,minute,second="00",fraction=""] = match;
    const milliseconds = Number(fraction.padEnd(3,"0"));
    const epoch = civilEpoch(+year,+month,+day,+hour,+minute,+second,milliseconds);
    const date = new Date(epoch);
    if (+year < 1 || date.getUTCFullYear() !== +year || date.getUTCMonth()+1 !== +month ||
        date.getUTCDate() !== +day || date.getUTCHours() !== +hour || date.getUTCMinutes() !== +minute ||
        date.getUTCSeconds() !== +second) return NaN;
    return epoch;
  }
  function centralEpoch(date) {
    const p = civilParts(date);
    return civilEpoch(+p.year,+p.month,+p.day,+p.hour,+p.minute,+p.second,date.getUTCMilliseconds());
  }
  function input(value = Date.now()) {
    const date = instant(value);
    if (!date) return "";
    const p = civilParts(date);
    return p.year.padStart(4,"0") + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute;
  }
  function candidates(value) {
    const wall = wallEpoch(value);
    if (!Number.isFinite(wall)) return [];
    // The offsets on either side of a transition include both occurrences of
    // a repeated hour. Round-tripping discards impossible spring clock times.
    const result = new Set();
    for (const delta of [-36,36]) {
      const probe = new Date(wall + delta * 3600000);
      const offset = centralEpoch(probe) - probe.getTime();
      const candidate = new Date(wall - offset);
      if (centralEpoch(candidate) === wall) result.add(candidate.toISOString());
    }
    return Array.from(result).sort();
  }
  function toISO(value, original, chosen) {
    const possible = candidates(value);
    if (!possible.length) {
      if (!Number.isFinite(wallEpoch(value))) throw Error("Enter a valid Central date and time.");
      throw Error("That time does not exist in Chicago when the clocks move forward. Choose another time.");
    }
    if (chosen && !possible.includes(chosen)) throw Error("Choose the Central time occurrence again.");
    const prior = instant(original);
    if (prior && (value.length === 16 ? input(prior) === value : centralEpoch(prior) === wallEpoch(value))) {
      // A form displays minutes; preserve subminute precision and the side of
      // the fall-back transition on an unrelated edit to an existing record.
      if (!chosen || Math.floor(prior.getTime()/60000) === Math.floor(Date.parse(chosen)/60000)) return prior.toISOString();
    }
    if (chosen) return chosen;
    if (possible.length > 1) throw Error("That Central time occurs twice. Choose the first or second occurrence.");
    return possible[0];
  }
  function format(value) {
    const date = instant(value);
    return date ? display.format(date) : "Unknown date";
  }
  function updateChoice(field) {
    if (!field || typeof field.closest !== "function" || typeof document === "undefined") return null;
    const previous = choices.get(field);
    if (previous && previous.wall === field.value) return previous.select;
    if (previous) { previous.label.remove(); choices.delete(field); }
    const possible = candidates(field.value);
    const anchor = field.closest("label");
    if (possible.length !== 2 || !anchor || typeof anchor.insertAdjacentElement !== "function") return null;
    const label = document.createElement("label");
    const caption = document.createElement("span");
    caption.textContent = "Which occurrence of this Central time?";
    const select = document.createElement("select");
    select.append(new Option("Choose first or second", ""));
    possible.forEach((iso,index) => select.append(new Option((index === 0 ? "First" : "Second") + " · " + format(iso),iso)));
    select.addEventListener("change", () => field.dispatchEvent(new Event("input",{bubbles:true})));
    label.append(caption,select); anchor.insertAdjacentElement("afterend",label);
    choices.set(field,{wall:field.value,label:label,select:select});
    return select;
  }
  function fromField(field, original) {
    return toISO(field.value,original,updateChoice(field)?.value);
  }
  if (typeof document !== "undefined") {
    for (const event of ["input","focusin"]) document.addEventListener(event, e => {
      if (e.target?.type === "datetime-local") updateChoice(e.target);
    });
    document.addEventListener("reset", e => {
      for (const field of e.target.querySelectorAll('input[type="datetime-local"]')) {
        const previous = choices.get(field);
        if (previous) { previous.label.remove(); choices.delete(field); }
      }
    });
  }
  window.TrackerTime = Object.freeze({
    zone:zone, label:"Central (Chicago)", input:input, toISO:toISO, candidates:candidates, bindInput:updateChoice, fromField:fromField, format:format,
    shortDate(value) { const date = instant(value); return date ? shortDay.format(date) : ""; },
    weekDate(value = Date.now()) { const date = instant(value); return date ? weekDay.format(date) : ""; },
    fileDate(value = Date.now()) { return input(value).slice(0,10); }
  });
})();
