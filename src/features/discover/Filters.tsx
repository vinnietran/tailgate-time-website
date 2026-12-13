import { useState } from "react";
import { Temporal } from "@js-temporal/polyfill";
import { deviceTimeZone } from "../../utils/eventTimeZone";
import { Sheet } from "./Sheet";

const dates = {
  all: "Any day", today: "Today", tomorrow: "Tomorrow", weekend: "This weekend",
  next7: "Next 7 days", custom: "Custom"
};
const prices = { all: "All", free: "Free", paid: "Paid" };

export type Filters = {
  date: keyof typeof dates;
  price: keyof typeof prices;
  start: string;
  end: string;
  available: boolean;
  radius: number | null;
  host: string;
};
export const defaults: Filters = {
  date: "all", price: "all", start: "", end: "", available: false, radius: null, host: ""
};

type EventRecord = {
  startDateTime: Date | null;
  timeZone?: string;
  distanceMiles?: number;
  isSoldOut: boolean;
  visibilityType: string;
  hostName?: string;
};

// Compare calendar days at the venue, including when the browser is in another time zone.
export function matchesFilters(item: EventRecord, filters: Filters, now: Date) {
  if (!item.startDateTime || (filters.available && item.isSoldOut)) return false;
  if (filters.radius && (item.distanceMiles == null || item.distanceMiles > filters.radius)) return false;
  if (filters.price !== "all" && item.visibilityType !== "open_" + filters.price) return false;
  if (filters.host.trim() && !item.hostName?.toLowerCase().includes(filters.host.trim().toLowerCase())) return false;
  if (filters.date === "all") return true;
  const date = (value: Date) => Temporal.Instant.fromEpochMilliseconds(value.getTime())
    .toZonedDateTimeISO(item.timeZone || deviceTimeZone()).toPlainDate();
  const event = date(item.startDateTime);
  const today = date(now);
  const days = today.until(event).days;
  switch (filters.date) {
    case "custom": return (!filters.start || event.toString() >= filters.start) && (!filters.end || event.toString() <= filters.end);
    case "today": return days === 0;
    case "tomorrow": return days === 1;
    case "next7": return days >= 0 && days < 7;
    case "weekend": return days >= 0 && days <= 7 - today.dayOfWeek && event.dayOfWeek >= 6;
  }
}

type Props = {
  initial: Filters;
  hasCenter: boolean;
  close: () => void;
  apply: (next: Filters) => void;
  count: (next: Filters) => number;
};

export function FilterSheet({initial, hasCenter, close, apply, count}: Props) {
  const [draft, setDraft] = useState(initial);
  const invalid = draft.date === "custom" && !!draft.end && draft.start > draft.end;
  const changes = (patch: Partial<Filters>) => setDraft({...draft, ...patch});
  const total = count(draft);
  const submit = () => {
    if (!invalid) apply(draft.date === "custom" && !draft.start && !draft.end ? {...draft, date: "all"} : draft);
  };
  return (
    <Sheet title="Filters" close={close} footer={<>
      <button onClick={close}>Cancel</button>
      <button onClick={() => setDraft(defaults)}>Reset</button>
      <button className="find-primary" onClick={submit} disabled={invalid}>
        Show {total} {total === 1 ? "tailgate" : "tailgates"}
      </button>
    </>}>
      <fieldset>
        <legend>Admission</legend>
        <div className="find-choices">
          {(Object.keys(prices) as Filters["price"][]).map(price =>
            <button key={price} aria-pressed={price === draft.price} onClick={() => changes({price})}>{prices[price]}</button>
          )}
        </div>
      </fieldset>
      <fieldset>
        <legend>Date</legend>
        <div className="find-choices">
          {(Object.keys(dates) as Filters["date"][]).map(date =>
            <button key={date} aria-pressed={date === draft.date} onClick={() => changes({date})}>{dates[date]}</button>
          )}
        </div>
        {draft.date === "custom" && <>
          <div className="find-dates">
            <label>From<input type="date" value={draft.start} onChange={e => changes({start: e.target.value})}/></label>
            <label>To<input type="date" value={draft.end} aria-invalid={invalid} onChange={e => changes({end: e.target.value})}/></label>
          </div>
          {invalid && <p role="alert">End date must be on or after the start date.</p>}
        </>}
      </fieldset>
      <fieldset>
        <legend>Distance</legend>
        <div className="find-choices">
          {[null, 5, 10, 25, 50].map(radius =>
            <button key={radius ?? "any"} disabled={!!radius && !hasCenter}
              aria-pressed={draft.radius === radius} onClick={() => changes({radius})}>
              {radius ? `${radius} mi` : "Any"}
            </button>
          )}
        </div>
        {!hasCenter && <p>Set a location to filter by distance.</p>}
      </fieldset>
      <div className="find-group">
        <label className="find-check">Available only
          <input type="checkbox" role="switch" checked={draft.available} onChange={e => changes({available: e.target.checked})}/>
        </label>
        <p>Hide sold-out tailgates.</p>
      </div>
      <div className="find-group">
        <label>Host<input type="search" placeholder="Search host name" maxLength={120}
          value={draft.host} onChange={e => changes({host: e.target.value})} onKeyDown={e => {if (e.key === "Enter") submit();}} /></label>
      </div>
    </Sheet>
  );
}
