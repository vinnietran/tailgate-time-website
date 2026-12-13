import { httpsCallable } from "firebase/functions";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { functions } from "../../lib/firebase";
import { paidTailgateLink } from "../../lib/paidTailgateAnalytics";
import { FindIcon, Sheet } from "./Sheet";

type History = {
  id: string;
  name: string;
  startedAt: number;
  canRate: boolean;
  myRating: number | null;
};

type Profile = {
  hostId: string;
  averageRating: number | null;
  ratingCount: number;
  pastEvents: History[];
  ratingsAvailable: boolean;
};

type Props = {
  id: string;
  name: string;
  signedIn: boolean;
  close: () => void;
  upcoming: { id: string; eventName: string }[];
};

export function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase();
}

function Rating({event, hostId, refresh}: {event: History; hostId: string; refresh: () => void}) {
  const [rating, setRating] = useState(event.myRating ?? 0);
  const [status, setStatus] = useState<"ready" | "saving" | "error" | "saved">("ready");

  async function submit() {
    if (!functions || !event.canRate || rating < 1 || rating > 5) return;
    setStatus("saving");
    try {
      await httpsCallable(functions, "rateDiscoverHost")({ hostId, eventId: event.id, rating });
      setStatus("saved");
      refresh();
    } catch {
      setStatus("error");
    }
  }
  return (
    <div className="find-rating">
      <strong>Rate this host</strong>
      <div role="group" aria-label={`Your rating for ${event.name}`}>
        {[1, 2, 3, 4, 5].map(stars =>
          <button key={stars} aria-label={`${stars} star${stars === 1 ? "" : "s"}`} aria-pressed={stars === rating}
            disabled={status === "saving"} onClick={() => {setRating(stars); setStatus("ready");}}>
            <FindIcon name="star" filled={stars <= rating} />
          </button>
        )}
      </div>
      {rating > 0 && rating !== event.myRating && status !== "saved" &&
        <button disabled={status === "saving"} className="find-link" onClick={() => void submit()}>
          {status === "saving" ? "Saving…" : "Save rating"}
        </button>}
      {status === "error" && <p role="alert">Couldn’t save your rating. Try again.</p>}
      {status === "saved" && <p role="status">Rating saved.</p>}
    </div>
  );
}

export function HostProfile({id, name, signedIn, close, upcoming}: Props) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const refresh = () => setAttempt(n => n + 1);
  useEffect(() => {
    if (!signedIn || !functions) return;
    let active = true;
    const load = httpsCallable<{hostId: string}, Profile>(functions, "getDiscoverHostProfile");
    setFailed(false);
    load({hostId: id}).then(({data}) => {
      if (data.hostId !== id || !Array.isArray(data.pastEvents)) throw new Error("Missing host");
      if (active) setProfile(data);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [id, signedIn, attempt]);

  return (
    <Sheet title="Host profile" close={close}>
      <div className="find-group find-profile">
        <span className="find-initials">{initials(name)}</span>
        <div><h3>{name}</h3>
          {profile?.ratingsAvailable && (profile.averageRating != null ?
            <p>★ {profile.averageRating.toFixed(1)} · {profile.ratingCount} {profile.ratingCount === 1 ? "rating" : "ratings"}</p>
            : <p>No ratings yet</p>)}
        </div>
      </div>
      {upcoming.length > 0 && <div className="find-group">
        <h3>Upcoming tailgates</h3>
        {upcoming.map(item => <Link key={item.id} to={paidTailgateLink(item.id, "discover")}>{item.eventName} ›</Link>)}
      </div>}
      {!signedIn ? <p><Link to="/login">Sign in</Link> to view past tailgates and ratings.</p> :
        functions && <>
          {failed ? <p role="alert">Couldn’t load host history. <button className="find-link" onClick={refresh}>Try again</button></p> :
            !profile && <p role="status">Loading past tailgates…</p>}
          {profile && <>
            <div className="find-group"><h3>Past tailgates</h3>
              {profile.pastEvents.length === 0 && <p>No past public tailgates yet.</p>}
              {profile.pastEvents.map(event => <div className="find-history" key={event.id}>
                <strong>{event.name}</strong>
                <p>{new Date(event.startedAt).toLocaleDateString(undefined, {dateStyle: "long"})}</p>
                {profile.ratingsAvailable && event.canRate && <Rating event={event} hostId={id} refresh={refresh}/>}
              </div>)}
            </div>
            {profile.ratingsAvailable && <p>Only your star rating counts toward the host’s average. Your name stays private.</p>}
          </>}
        </>}
    </Sheet>
  );
}
