import { useState } from "react";
import { Sheet } from "./Sheet";

export type Place = { label: string; lat: number; lng: number };
export type Favorites = { savedIds: string[]; teams: string[]; places: Place[] };

export function words(text = "") {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// Persist only IDs and preferences. Cards always come from the current public listings.
function normalize(raw: Favorites): Favorites {
  const teams = new Map<string, string>();
  for (const team of Array.isArray(raw.teams) ? raw.teams : []) {
    if (typeof team === "string" && words(team)) teams.set(words(team), team.trim());
  }
  const places = new Map<string, Place>();
  for (const place of Array.isArray(raw.places) ? raw.places : []) {
    if (typeof place?.label !== "string" || !words(place.label)) continue;
    const { lat, lng, label } = place;
    if (Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180) {
      places.set(words(label), { label, lat: Number(lat.toFixed(2)), lng: Number(lng.toFixed(2)) });
    }
  }
  return {
    savedIds: Array.isArray(raw.savedIds) ? [...new Set(raw.savedIds.filter(id => typeof id === "string"))] : [],
    places: [...places.values()].slice(0, 3),
    teams: [...teams.values()]
  };
}

// Discover remounts when the signed-in account changes.
export function useFavorites(storageKey: string) {
  const [favorites, setFavorites] = useState<Favorites>(() => {
    try {
      return normalize(JSON.parse(localStorage.getItem(storageKey) ?? "{}"));
    } catch {
      return {savedIds: [], places: [], teams: []};
    }
  });
  const [storageError, setStorageError] = useState(false);

  function save(next: Favorites) {
    const clean = normalize(next);
    setFavorites(clean);
    try {
      localStorage.setItem(storageKey, JSON.stringify(clean));
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }

  function toggleSaved(id: string) {
    const { savedIds } = favorites;
    save({...favorites, savedIds: savedIds.includes(id) ? savedIds.filter(key => key !== id) : [...savedIds, id]});
  }

  return {favorites, save, toggleSaved, storageError};
}

type Props = {
  favorites: Favorites;
  save: (favorites: Favorites) => void;
  close: () => void;
  suggestions: string[];
  search: (text: string) => Promise<Place | null>;
  currentArea: Place | null;
};

export function FavoritesSheet({favorites, save, close, suggestions, search, currentArea}: Props) {
  const [draft, setDraft] = useState(favorites);
  const [team, setTeam] = useState("");
  const [city, setCity] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const { teams, places } = draft;
  const suggested = normalize({...draft, teams: [...teams, ...suggestions]}).teams.slice(teams.length, teams.length + 5);
  const availableArea = currentArea && places.every(place => words(place.label) !== words(currentArea.label));

  function addTeam(name: string) {
    setDraft(normalize({...draft, teams: [...teams, name]}));
    setTeam("");
  }

  async function apply(done: boolean) {
    let next = draft;
    if (team.trim() && done) next = normalize({...draft, teams: [...teams, team]});
    if (city.trim()) {
      setLoading(true);
      const place = await search(city.trim()).catch(() => null);
      setLoading(false);
      if (!place) {
        setError("Couldn’t find that area. Try another city or ZIP code.");
        return;
      }
      setCity("");
      setError("");
      next = normalize({...next, places: [...places, place]});
    }
    if (done) {
      save(next);
      close();
    } else setDraft(next);
  }

  return (
    <Sheet title="Your favorites" close={close} footer={<>
      <button onClick={close}>Cancel</button>
      <button className="find-primary" disabled={loading} onClick={() => void apply(true)}>Done</button>
    </>}>
      <p>For you shows tailgates for your teams and events within 25 miles of your favorite areas.</p>
      <fieldset disabled={loading}>
        <legend>Teams</legend>
        <div className="find-choices">
          {teams.map(name => <button key={name} aria-label={`Remove ${name}`} aria-pressed="true"
            onClick={() => setDraft({...draft, teams: teams.filter(item => item !== name)})}>{name} ×</button>)}
        </div>
        <form onSubmit={event => {event.preventDefault(); addTeam(team);}}>
          <label>Team name<input value={team} placeholder="Add a team" maxLength={80} onChange={e => setTeam(e.target.value)}/></label>
          <button aria-label="Add team" className="find-round" disabled={!words(team)}>+</button>
        </form>
        {!!suggested.length && <>
          <p>From nearby tailgates</p>
          <div className="find-choices">
            {suggested.map(name => <button key={name} onClick={() => addTeam(name)}>{name} +</button>)}
          </div>
        </>}
      </fieldset>
      <fieldset disabled={loading}>
        <legend>Favorite areas · {places.length} of 3</legend>
        <div className="find-choices">
          {places.map(place => <button key={place.label} aria-label={`Remove ${place.label}`} aria-pressed="true"
            onClick={() => setDraft({...draft, places: places.filter(item => item !== place)})}>{place.label} ×</button>)}
        </div>
        {places.length < 3 && <>
          <form onSubmit={event => {event.preventDefault(); void apply(false);}}>
            <label>City or ZIP code<input value={city} placeholder="Add an area" maxLength={160}
              onChange={e => {setCity(e.target.value); setError("");}} /></label>
            <button aria-label="Add area" className="find-round" disabled={!city.trim()}>+</button>
          </form>
          {availableArea && <button className="find-link" onClick={() => {
            setDraft(normalize({...draft, places: [...places, currentArea]}));
            setCity("");
            setError("");
          }}>Add {currentArea.label}</button>}
          {error && <p role="alert">{error}</p>}
          {loading && <p role="status">Finding area…</p>}
        </>}
      </fieldset>
      <p>Favorites stay in this browser. Areas use approximate locations.</p>
    </Sheet>
  );
}
