import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { addDoc, collection, doc, getDoc, updateDoc } from "firebase/firestore";
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { useLocation, useNavigate } from "react-router-dom";
import EventTimeZoneField from "../components/EventTimeZoneField";
import { useEventTimeZone } from "../hooks/useEventTimeZone";
import { deviceTimeZone, dateTimeInputs, eventDateTime, eventEndDateTime, eventTimelineWindow, timeZoneLabel, TIME_ZONE_DATE_ERROR } from "../utils/eventTimeZone";
import AppShell from "../components/AppShell";
import { IconCalendar, IconLocation } from "../components/Icons";
import {
  formatPriceInput,
  MIN_TICKET_PRICE_CENTS,
  parseCapacityInput,
  parseGuestPlusLimitInput,
  parsePriceInputToCents,
  parseTicketSalesCutoffDaysInput
} from "../features/create-event/ticketing";
import {
  MAX_TICKET_TYPES,
  createDefaultTicketType,
  hasRequiredTicketTypes,
  limitTicketTypeDescriptionInput,
  limitTicketTypeNameInput,
  resolveLowestTicketTypePriceCents,
  sanitizeTicketTypeDescription,
  sanitizeTicketTypeName,
  type EventTicketType
} from "../features/ticketing/ticketTypes";
import { useAuth } from "../hooks/useAuth";
import { usePlacesAutocomplete } from "../hooks/usePlacesAutocomplete";
import { useStripeConnectAccount } from "../hooks/useStripeConnectAccount";
import { db, functions as firebaseFunctions, storage } from "../lib/firebase";
import { VisibilityType } from "../types";
import {
  EARLY_ADOPTER_MIN_TICKETS_SOLD,
  EARLY_ADOPTER_PLATFORM_FEE_PERCENT,
  STANDARD_PLATFORM_FEE_PERCENT
} from "../utils/platformFees";
import { buildConnectCallbackUrl } from "../utils/connectCallbacks";
import { resolveLocationLabel } from "../utils/location";
import { estimateHostPayout } from "../utils/tailgate";
import type { PromotionEvent } from "../features/promotion/promotion";

type WizardStep = {
  key: "type" | "tickets" | "details" | "location" | "invite" | "review";
  title: string;
  subtitle: string;
};

type Guest = {
  id: string;
  name: string;
  phone: string;
};

type ExpectationKey =
  | "musicLiveDj"
  | "musicGameDayPlaylist"
  | "musicBandSet"
  | "musicCountryHits"
  | "musicHipHopHits"
  | "musicNoPreference"
  | "drinkByob"
  | "drinkWaterSoda"
  | "drinkBeerSelection"
  | "drinkCraftCocktails"
  | "drinkPremiumSpirits"
  | "drinkDryFriendly"
  | "amenityLawnGames"
  | "amenityTvWall"
  | "amenityShadedSetup"
  | "amenityPowerAccess"
  | "amenityFamilyZone"
  | "amenityClimateControl";

type Expectations = Record<ExpectationKey, boolean>;

type QuizChoice = {
  id: string;
  text: string;
};

type QuizQuestion = {
  id: string;
  questionText: string;
  choices: QuizChoice[];
  correctChoiceId: string | null;
  type: "multiple" | "truefalse";
};

type QuizQuestionError = {
  questionText?: string;
  choices?: Record<string, string>;
  correctChoiceId?: string;
};

type TimelineDraftStep = {
  id: string;
  title: string;
  description: string;
  startTime: string;
  durationHours: number;
  durationMinutes: number;
  durationSeconds: number;
};

type LatLng = {
  lat: number;
  lng: number;
};

type LocationTerm = {
  value: string;
  offset?: number;
};

type LocationRecord = {
  label?: string;
  description?: string;
  displayAddress?: string;
  formatted?: string;
  formattedAddress?: string;
  address?: string;
  text?: string;
  shortAddress?: string;
  name?: string;
  mainText?: string;
  secondaryText?: string;
  placeId?: string;
  reference?: string;
  types?: string[];
  terms?: LocationTerm[];
  lat?: number;
  lng?: number;
  addressComponents?: Array<Record<string, unknown>>;
};

type CoverImageDraft = {
  id: string;
  file: File;
  previewUrl: string;
};

const baseWizardSteps: WizardStep[] = [
  { key: "type", title: "Step 1", subtitle: "Tailgate Type" },
  { key: "details", title: "Step 2", subtitle: "Event Details" },
  { key: "location", title: "Step 3", subtitle: "Event Location" },
  { key: "invite", title: "Step 4", subtitle: "Invite Friends" },
  { key: "review", title: "Step 5", subtitle: "Review and Create" }
];

const paidWizardSteps: WizardStep[] = [
  { key: "type", title: "Step 1", subtitle: "Tailgate Type" },
  { key: "tickets", title: "Step 2", subtitle: "Tickets & Pricing" },
  { key: "details", title: "Step 3", subtitle: "Event Details" },
  { key: "location", title: "Step 4", subtitle: "Event Location" },
  { key: "invite", title: "Step 5", subtitle: "Optional Add-ons" },
  { key: "review", title: "Step 6", subtitle: "Review and Create" }
];

function WizardDialog({ children, onDismiss }: { children: React.ReactNode; onDismiss: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    // Close while still attached so the browser can restore focus to the trigger.
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog ref={dialogRef} className="host-dialog" aria-labelledby="host-dialog-title"
      onCancel={(event) => { event.preventDefault(); onDismiss(); }}>
      {children}
    </dialog>
  );
}

function AccessIcon({ type }: { type: VisibilityType }) {
  return (
    <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {type === "private" ? (
        <><rect x="2" y="4" width="20" height="16" rx="3" /><path d="m3 6 9 7 9-7" /></>
      ) : type === "open_free" ? (
        <><circle cx="12" cy="12" r="10" /><ellipse cx="12" cy="12" rx="4.5" ry="10" /><path d="M2 12h20" /></>
      ) : (
        <g transform="rotate(-40 12 12)">
          <path d="M2 6h20v4a2 2 0 0 0 0 4v4H2v-4a2 2 0 0 0 0-4Z" />
          <path d="M15 6v12" strokeDasharray="2 3" />
        </g>
      )}
    </svg>
  );
}

const visibilityOptions: Array<{
  key: VisibilityType;
  label: string;
  description: string;
}> = [
  { key: "private", label: "Invite Only", description: "Only your guests can see and join this tailgate." },
  { key: "open_free", label: "Open (Free)", description: "Anyone nearby can find it and join for free." },
  { key: "open_paid", label: "Open (Paid)", description: "Fans can find your tailgate and buy tickets." }
];

const visibilityHowItWorks: Record<VisibilityType, { title: string; bullets: string[] }> = {
  private: {
    title: "Invite Only",
    bullets: [
      "Only people you invite can see and join this tailgate.",
      "Best for friends, family, and private groups."
    ]
  },
  open_free: {
    title: "Open (Free)",
    bullets: [
      "Anyone nearby can discover and join your tailgate.",
      "Great for growing your tailgate community.",
      "You are not charging for entry."
    ]
  },
  open_paid: {
    title: "Open (Paid)",
    bullets: [
      "Anyone nearby can discover and buy tickets to your tailgate.",
      "You earn money per ticket sold.",
      `TailgateTime's standard platform fee is ${STANDARD_PLATFORM_FEE_PERCENT}%.`,
      `The ${EARLY_ADOPTER_PLATFORM_FEE_PERCENT}% early adopter rate applies for one year after a qualifying event with at least ${EARLY_ADOPTER_MIN_TICKETS_SOLD} tickets sold before October 1, 2026.`
    ]
  }
};

const expectationGroups: Array<{
  key: string;
  title: string;
  description: string;
  options: Array<{ key: ExpectationKey; label: string }>;
}> = [
  {
    key: "music",
    title: "Sound",
    description: "Set the game-day soundtrack guests can expect.",
    options: [
      { key: "musicLiveDj", label: "Live DJ booth" },
      { key: "musicGameDayPlaylist", label: "Curated game-day playlist" },
      { key: "musicBandSet", label: "Live band set" },
      { key: "musicCountryHits", label: "Country hits" },
      { key: "musicHipHopHits", label: "Hip-hop / throwbacks" },
      { key: "musicNoPreference", label: "Low-key audio vibe" }
    ]
  },
  {
    key: "drinks",
    title: "Drinks",
    description: "Tell guests what the bar setup looks like.",
    options: [
      { key: "drinkByob", label: "Bring-your-own welcome" },
      { key: "drinkWaterSoda", label: "Water + soft drinks stocked" },
      { key: "drinkBeerSelection", label: "Beer lineup ready" },
      { key: "drinkCraftCocktails", label: "Mixed cocktails available" },
      { key: "drinkPremiumSpirits", label: "Premium spirits" },
      { key: "drinkDryFriendly", label: "Dry / non-alcohol focus" }
    ]
  },
  {
    key: "amenities",
    title: "Setup",
    description: "Highlight comfort extras and host equipment.",
    options: [
      { key: "amenityLawnGames", label: "Lawn games" },
      { key: "amenityTvWall", label: "TV / game screen" },
      { key: "amenityShadedSetup", label: "Shade tents / canopy" },
      { key: "amenityPowerAccess", label: "Power + charging access" },
      { key: "amenityFamilyZone", label: "Family-friendly zone" },
      { key: "amenityClimateControl", label: "Fans / heaters on-site" }
    ]
  }
];

const expectationOptions = expectationGroups.flatMap((group) => group.options);

const expectationsDefaults: Expectations = {
  musicLiveDj: false,
  musicGameDayPlaylist: false,
  musicBandSet: false,
  musicCountryHits: false,
  musicHipHopHits: false,
  musicNoPreference: false,
  drinkByob: false,
  drinkWaterSoda: false,
  drinkBeerSelection: false,
  drinkCraftCocktails: false,
  drinkPremiumSpirits: false,
  drinkDryFriendly: false,
  amenityLawnGames: false,
  amenityTvWall: false,
  amenityShadedSetup: false,
  amenityPowerAccess: false,
  amenityFamilyZone: false,
  amenityClimateControl: false
};

const seededContacts: Guest[] = [
  { id: "c-anna", name: "Anna Haro", phone: "555-522-8243" },
  { id: "c-daniel", name: "Daniel Higgins Jr.", phone: "555-478-7672" },
  { id: "c-david", name: "David Taylor", phone: "555-610-6679" },
  { id: "c-hank", name: "Hank M. Zakroff", phone: "(555) 766-4823" },
  { id: "c-john", name: "John Appleseed", phone: "888-555-5512" },
  { id: "c-kate", name: "Kate Bell", phone: "(555) 564-8583" }
];

function firstString(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

const CONNECT_RETURN_URL =
  import.meta.env.VITE_CONNECT_RETURN_URL ?? "https://tailgate-time.com/connect-return";
const CONNECT_REFRESH_URL =
  import.meta.env.VITE_CONNECT_REFRESH_URL ?? "https://tailgate-time.com/connect-refresh";
const MAPS_API_KEY = (
  import.meta.env.MAPS_API_KEY ??
  import.meta.env.VITE_MAPS_API_KEY ??
  ""
).trim();
const MAX_COVER_IMAGES = 5;
const MAX_COVER_IMAGE_SIZE_BYTES = 10 * 1024 * 1024;
const MAX_QUIZ_QUESTIONS = 10;
const PROMO_CUTOFF_DISPLAY = "10/1/2026";
const emptyQuizQuestionFallback: QuizQuestion = {
  id: "q1",
  questionText: "",
  choices: [
    { id: "a", text: "" },
    { id: "b", text: "" },
    { id: "c", text: "" },
    { id: "d", text: "" }
  ],
  correctChoiceId: null,
  type: "multiple"
};

function formatPhone(text: string) {
  const digits = text.replace(/\D/g, "").slice(0, 10);
  const part1 = digits.slice(0, 3);
  const part2 = digits.slice(3, 6);
  const part3 = digits.slice(6, 10);

  if (digits.length <= 3) return part1;
  if (digits.length <= 6) return `(${part1}) ${part2}`;
  return `(${part1}) ${part2}-${part3}`;
}

function formatUsdFromCents(valueCents: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD"
  }).format(valueCents / 100);
}

function createLocalId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function parseDurationPart(value: string) {
  if (!value.trim()) return 0;
  const parsed = Number(value.replace(/\D/g, ""));
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor(parsed));
}

function nextQuizQuestionId(existing: QuizQuestion[]): string {
  const used = new Set(existing.map((question) => question.id));
  let i = 1;
  while (used.has(`q${i}`)) i += 1;
  return `q${i}`;
}

function createEmptyQuizQuestion(existing: QuizQuestion[]): QuizQuestion {
  return {
    id: nextQuizQuestionId(existing),
    questionText: "",
    choices: [
      { id: "a", text: "" },
      { id: "b", text: "" },
      { id: "c", text: "" },
      { id: "d", text: "" }
    ],
    correctChoiceId: null,
    type: "multiple"
  };
}

function sanitizeStorageFileName(fileName: string) {
  const trimmed = fileName.trim().toLowerCase();
  const split = trimmed.split(".");
  const extension = split.length > 1 ? split.pop() : undefined;
  const safeExtension = extension?.replace(/[^a-z0-9]/g, "") || "jpg";
  return safeExtension;
}

async function uploadCoverImagesForTailgate(
  hostUserId: string,
  coverImageDrafts: CoverImageDraft[]
) {
  const storageService = storage;
  if (!storageService || coverImageDrafts.length === 0) {
    return [] as string[];
  }

  const createdAt = Date.now();
  return Promise.all(
    coverImageDrafts.map(async (draft, index) => {
      const extension = sanitizeStorageFileName(draft.file.name);
      const imageRef = ref(
        storageService,
        `tailgateCovers/${hostUserId}/${createdAt}-${index}-${createLocalId()}.${extension}`
      );
      await uploadBytes(imageRef, draft.file, {
        contentType: draft.file.type || "image/jpeg"
      });
      return getDownloadURL(imageRef);
    })
  );
}

function formatDurationCountdown(diffMs: number) {
  if (diffMs <= 0) return "00:00:00";
  const totalSeconds = Math.floor(diffMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function floorToMinute(value: Date) {
  const next = new Date(value);
  next.setSeconds(0, 0);
  return next;
}

function formatAddressBlock(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("\n")) return trimmed;

  const parts = trimmed
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length <= 1) return trimmed;
  return parts.join("\n");
}

function buildLocationPayload(
  record: LocationRecord | null,
  fallbackLabel: string,
  coords: LatLng | null
): LocationRecord | string {
  const trimmedFallback = fallbackLabel.trim();
  if (!record) {
    return trimmedFallback;
  }

  const baseLabel =
    record.label ??
    record.description ??
    record.displayAddress ??
    record.formatted ??
    record.formattedAddress ??
    record.name ??
    record.mainText ??
    record.text ??
    trimmedFallback;

  const payload: LocationRecord = {
    label: record.label ?? baseLabel,
    description: record.description ?? baseLabel,
    displayAddress: record.displayAddress ?? record.formattedAddress ?? record.formatted ?? baseLabel,
    formatted: record.formatted ?? record.formattedAddress ?? baseLabel,
    formattedAddress: record.formattedAddress ?? record.formatted ?? baseLabel,
    address: record.address ?? record.formattedAddress ?? baseLabel,
    text: record.text ?? baseLabel,
    shortAddress: record.shortAddress ?? record.secondaryText,
    name: record.name ?? record.mainText ?? baseLabel,
    mainText: record.mainText,
    secondaryText: record.secondaryText,
    placeId: record.placeId,
    reference: record.reference,
    types: record.types,
    terms: record.terms,
    addressComponents: record.addressComponents
  };

  const resolvedLat = coords?.lat ?? record.lat;
  const resolvedLng = coords?.lng ?? record.lng;
  if (typeof resolvedLat === "number") {
    payload.lat = resolvedLat;
  }
  if (typeof resolvedLng === "number") {
    payload.lng = resolvedLng;
  }

  (Object.keys(payload) as Array<keyof LocationRecord>).forEach((key) => {
    const value = payload[key];
    if (
      value === undefined ||
      value === null ||
      (typeof value === "string" && value.trim().length === 0) ||
      (Array.isArray(value) && value.length === 0)
    ) {
      delete payload[key];
    }
  });

  return payload;
}

function requiresDiscoverableLocation(visibilityType: VisibilityType) {
  return visibilityType === "open_free" || visibilityType === "open_paid";
}

const OPEN_TAILGATE_LOCATION_ERROR =
  "Open tailgates need a location that can be placed on the map so they appear in Discover.";

function buildMapEmbedUrl(coords: LatLng, mapsApiKey: string): string | null {
  if (!mapsApiKey) return null;
  const query = `${coords.lat},${coords.lng}`;
  const url = new URL("https://www.google.com/maps/embed/v1/place");
  url.searchParams.set("key", mapsApiKey);
  url.searchParams.set("q", query);
  url.searchParams.set("zoom", "14");
  return url.toString();
}

export default function CreateTailgateWizard() {
  const location = useLocation();
  const { user } = useAuth();
  const navigate = useNavigate();
  const connectRedirectPath = `${location.pathname}${location.search}`;
  const connectReturnUrl = buildConnectCallbackUrl(CONNECT_RETURN_URL, connectRedirectPath);
  const connectRefreshUrl = buildConnectCallbackUrl(
    CONNECT_REFRESH_URL,
    connectRedirectPath
  );

  const [stepIndex, setStepIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const advancingRef = useRef(false);
  const [advancing, setAdvancing] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [payoutModalOpen, setPayoutModalOpen] = useState(false);
  const [paidFeeModalOpen, setPaidFeeModalOpen] = useState(false);
  const [typeInfoVisible, setTypeInfoVisible] = useState<VisibilityType | null>(null);
  const [payoutSetupLoading, setPayoutSetupLoading] = useState(false);
  const [payoutSetupError, setPayoutSetupError] = useState<string | null>(null);

  const [eventName, setEventName] = useState("");
  const [eventDescription, setEventDescription] = useState("");
  const [teamName, setTeamName] = useState("");
  const [stadiumName, setStadiumName] = useState("");
  const [eventDate, setEventDate] = useState("");
  const [eventTime, setEventTime] = useState("");
  const [eventEndTime, setEventEndTime] = useState("");

  const [locationSummary, setLocationSummary] = useState("");
  const [locationRecord, setLocationRecord] = useState<LocationRecord | null>(null);
  const [locationCoords, setLocationCoords] = useState<LatLng | null>(null);
  const locationRequestVersion = useRef(0);
  const [resolvingLocation, setResolvingLocation] = useState(false);
  const [locationInputFocused, setLocationInputFocused] = useState(false);

  const eventZone = useEventTimeZone(locationSummary, locationCoords);
  const timeZone = eventZone.timeZone;
  const toStartDateTime = (date: string, time: string) => eventDateTime(date, time, timeZone);
  const toEndDateTime = (date: string, start: string, end: string) => eventEndDateTime(date, start, end, timeZone);
  const buildTimelineWindow = (base: Date, time: string, hours: number, minutes: number, seconds: number) =>
    eventTimelineWindow(base, time, hours, minutes, seconds, timeZone);
  const getStartDateTimeError = (date: string, time: string) => {
    const start = toStartDateTime(date, time);
    if (!start) return TIME_ZONE_DATE_ERROR;
    return start < floorToMinute(new Date()) ? "Start time must be in the future." : null;
  };

  const [visibilityType, setVisibilityType] = useState<VisibilityType>("private");
  const publicTeam = visibilityType === "private" ? "" : teamName.trim().replace(/\s+/g, " ");
  const publicStadium = visibilityType === "private" ? "" : stadiumName.trim().replace(/\s+/g, " ");
  const [ticketTypes, setTicketTypes] = useState<EventTicketType[]>([]);
  const [ticketSalesCutoffDaysInput, setTicketSalesCutoffDaysInput] = useState("0");
  const [expectations, setExpectations] = useState<Expectations>(expectationsDefaults);

  const [guests, setGuests] = useState<Guest[]>([]);
  const [allowGuestPlusOnInvite, setAllowGuestPlusOnInvite] = useState(false);
  const [maxAdditionalGuestsPerInvite, setMaxAdditionalGuestsPerInvite] = useState("2");
  const [contactSearch, setContactSearch] = useState("");
  const [contactModalOpen, setContactModalOpen] = useState(false);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);

  const [manualGuestName, setManualGuestName] = useState("");
  const [manualGuestPhone, setManualGuestPhone] = useState("");

  const [quizTitle, setQuizTitle] = useState("");
  const [quizTitleError, setQuizTitleError] = useState("");
  const [quizQuestions, setQuizQuestions] = useState<QuizQuestion[]>([
    createEmptyQuizQuestion([])
  ]);
  const [currentQuizQuestionIndex, setCurrentQuizQuestionIndex] = useState(0);
  const [quizErrors, setQuizErrors] = useState<Record<number, QuizQuestionError>>({});
  const [quizValidationMessage, setQuizValidationMessage] = useState<string | null>(null);
  const [quizEnabled, setQuizEnabled] = useState(false);
  const [timelineEnabled, setTimelineEnabled] = useState(false);
  const [timelineSteps, setTimelineSteps] = useState<TimelineDraftStep[]>([]);
  const [timelineTitle, setTimelineTitle] = useState("");
  const [timelineDescription, setTimelineDescription] = useState("");
  const [timelineStartTime, setTimelineStartTime] = useState("09:00");
  const [timelineDurationHours, setTimelineDurationHours] = useState("0");
  const [timelineDurationMinutes, setTimelineDurationMinutes] = useState("0");
  const [timelineDurationSeconds, setTimelineDurationSeconds] = useState("0");
  const [editingTimelineId, setEditingTimelineId] = useState<string | null>(null);
  const [coverImageDrafts, setCoverImageDrafts] = useState<CoverImageDraft[]>([]);
  const coverImageInputRef = useRef<HTMLInputElement | null>(null);
  const coverImageDraftsRef = useRef<CoverImageDraft[]>([]);
  const {
    ready: payoutReady,
    status: connectStatus,
    loading: payoutAccountLoading,
    hostPlatformFeePercent,
    hostPromoEndsAtMs
  } = useStripeConnectAccount(user?.uid);
  const reconcileHostPromoEligibility = useMemo(
    () =>
      firebaseFunctions
        ? httpsCallable(firebaseFunctions, "reconcileHostEarlyAdopterPromoEligibility")
        : null,
    []
  );

  const [errors, setErrors] = useState<Record<string, string>>({});
  const guestInvitesEnabled = visibilityType === "private";
  const [sendInvitationsLater, setSendInvitationsLater] = useState(false);
  const quizCreationAllowed = visibilityType === "private";
  const hostPlatformFeeRate = hostPlatformFeePercent / 100;
  const activeTicketTypes = useMemo(
    () => ticketTypes.filter((ticketType) => ticketType.isActive !== false),
    [ticketTypes]
  );
  const hasTicketCapacities = useMemo(
    () =>
      activeTicketTypes.length > 0 &&
      activeTicketTypes.every(
        (ticketType) =>
          typeof ticketType.quantityAvailable === "number" && ticketType.quantityAvailable > 0
      ),
    [activeTicketTypes]
  );
  const calculatedEventCapacity = useMemo(() => {
    if (!hasTicketCapacities) {
      return null;
    }
    return activeTicketTypes.reduce(
      (sum, ticketType) => sum + (ticketType.quantityAvailable ?? 0),
      0
    );
  }, [activeTicketTypes, hasTicketCapacities]);
  const minimumTicketTypePriceCents = useMemo(
    () => resolveLowestTicketTypePriceCents(activeTicketTypes),
    [activeTicketTypes]
  );

  const createEditableTicketType = useCallback(
    (overrides?: Partial<EventTicketType>): EventTicketType => {
      const now = new Date();
      const base = createDefaultTicketType({
        eventId: null,
        priceCents: MIN_TICKET_PRICE_CENTS,
        currency: "USD",
        now
      });
      return {
        ...base,
        id: overrides?.id ?? createLocalId(),
        sortOrder: overrides?.sortOrder ?? base.sortOrder,
        name: overrides?.name ?? base.name,
        description: overrides?.description ?? base.description,
        priceCents: overrides?.priceCents ?? base.priceCents,
        currency: overrides?.currency ?? base.currency,
        quantityAvailable:
          overrides?.quantityAvailable === undefined
            ? base.quantityAvailable
            : overrides.quantityAvailable,
        isActive: overrides?.isActive ?? true,
        createdAt: overrides?.createdAt ?? now,
        updatedAt: overrides?.updatedAt ?? now
      };
    },
    []
  );

  const filteredContacts = useMemo(() => {
    const query = contactSearch.trim().toLowerCase();
    if (!query) return seededContacts;
    return seededContacts.filter((contact) =>
      `${contact.name} ${contact.phone}`.toLowerCase().includes(query)
    );
  }, [contactSearch]);

  const ticketSalesCutoffInvalid = useMemo(() => {
    if (visibilityType !== "open_paid") return false;
    return parseTicketSalesCutoffDaysInput(ticketSalesCutoffDaysInput) === null;
  }, [ticketSalesCutoffDaysInput, visibilityType]);

  const activeWizardSteps = visibilityType === "open_paid" ? paidWizardSteps : baseWizardSteps;
  const currentStep = activeWizardSteps[stepIndex] ?? activeWizardSteps[0];
  const currentStepKey = currentStep.key;
  const stepNumberFor = useCallback(
    (key: WizardStep["key"]) => activeWizardSteps.findIndex((step) => step.key === key) + 1,
    [activeWizardSteps]
  );
  const progressLabel = `Step ${stepIndex + 1} of ${activeWizardSteps.length}`;
  const stepSubtitle =
    currentStepKey === "invite"
      ? guestInvitesEnabled ? "Invite guests" : "Add-ons"
      : currentStep.subtitle;
  const stepLabel = (step: WizardStep) => step.key === "invite"
    ? guestInvitesEnabled ? "Guests & extras" : "Extras"
    : ({ type: "Type", tickets: "Tickets", details: "Details", location: "Location", review: "Review" }[step.key]);

  useEffect(() => {
    stepHeadingRef.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [currentStepKey]);

  const minimumEventDateTime = floorToMinute(new Date());
  const minimumEventDate = dateTimeInputs(minimumEventDateTime, timeZone).date;
  const minimumEventTime =
    eventDate === minimumEventDate ? dateTimeInputs(minimumEventDateTime, timeZone).time : undefined;
  const resolvedLocationDisplay = resolveLocationLabel(locationRecord);
  const locationDisplayText =
    formatAddressBlock(resolvedLocationDisplay ?? locationSummary) ?? locationSummary;
  const mapUrl = locationCoords ? buildMapEmbedUrl(locationCoords, MAPS_API_KEY) : null;
  const selectedVisibility = visibilityOptions.find((option) => option.key === visibilityType);
  const currentQuizQuestion =
    quizQuestions[currentQuizQuestionIndex] ?? emptyQuizQuestionFallback;
  const currentQuizErrors = quizErrors[currentQuizQuestionIndex] ?? {};
  const paidTicketEstimate = useMemo(() => {
    if (visibilityType !== "open_paid") return null;
    const validTicketTypes = activeTicketTypes.filter(
      (ticketType) =>
        Number.isFinite(ticketType.priceCents) &&
        ticketType.priceCents >= MIN_TICKET_PRICE_CENTS
    );
    if (validTicketTypes.length === 0) {
      return null;
    }

    const perTicketType = validTicketTypes.map((ticketType) => {
      const singleEstimate = estimateHostPayout({
        ticketsSold: 1,
        ticketPriceCents: ticketType.priceCents,
        platformFeeRate: hostPlatformFeeRate,
        stripeFeePercent: 0,
        stripeFeeFixed: 0
      });

      const ticketQuantity =
        typeof ticketType.quantityAvailable === "number" && ticketType.quantityAvailable > 0
          ? ticketType.quantityAvailable
          : null;
      const selloutEstimate = ticketQuantity
        ? estimateHostPayout({
            ticketsSold: ticketQuantity,
            ticketPriceCents: ticketType.priceCents,
            platformFeeRate: hostPlatformFeeRate,
            stripeFeePercent: 0,
            stripeFeeFixed: 0
          })
        : null;

      return {
        id: ticketType.id,
        name: ticketType.name,
        priceCents: ticketType.priceCents,
        quantityAvailable: ticketQuantity,
        totalFee: Math.round(singleEstimate.platformFee),
        payout: Math.round(singleEstimate.payout),
        selloutGross: selloutEstimate ? Math.round(selloutEstimate.gross) : null,
        selloutTotalFee: selloutEstimate ? Math.round(selloutEstimate.platformFee) : null,
        selloutPayout: selloutEstimate ? Math.round(selloutEstimate.payout) : null
      };
    });

    const fees = perTicketType.map((ticketType) => ticketType.totalFee);
    const payouts = perTicketType.map((ticketType) => ticketType.payout);
    const selloutGrossValues = perTicketType
      .map((ticketType) => ticketType.selloutGross)
      .filter((value): value is number => value !== null);
    const selloutFeeValues = perTicketType
      .map((ticketType) => ticketType.selloutTotalFee)
      .filter((value): value is number => value !== null);

    return {
      ticketTypeCount: perTicketType.length,
      minPriceCents: Math.min(...perTicketType.map((ticketType) => ticketType.priceCents)),
      maxPriceCents: Math.max(...perTicketType.map((ticketType) => ticketType.priceCents)),
      minFee: Math.min(...fees),
      maxFee: Math.max(...fees),
      minPayout: Math.min(...payouts),
      maxPayout: Math.max(...payouts),
      selloutGrossMin: selloutGrossValues.length > 0 ? Math.min(...selloutGrossValues) : null,
      selloutGrossMax: selloutGrossValues.length > 0 ? Math.max(...selloutGrossValues) : null,
      selloutFeeMin: selloutFeeValues.length > 0 ? Math.min(...selloutFeeValues) : null,
      selloutFeeMax: selloutFeeValues.length > 0 ? Math.max(...selloutFeeValues) : null,
      perTicketType
    };
  }, [activeTicketTypes, hostPlatformFeeRate, visibilityType]);
  const hostPromoEndsLabel = useMemo(() => {
    if (!hostPromoEndsAtMs) {
      return null;
    }
    return new Intl.DateTimeFormat("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric"
    }).format(new Date(hostPromoEndsAtMs));
  }, [hostPromoEndsAtMs]);
  const filledQuizQuestions = quizQuestions.filter(
    (question) => question.questionText.trim() !== ""
  );
  const {
    suggestions: locationSuggestions,
    loading: locationSuggestionsLoading,
    resolveSuggestion: resolveLocationSuggestion,
    clearSuggestions: clearLocationSuggestions
  } = usePlacesAutocomplete({
    mapsApiKey: MAPS_API_KEY,
    value: locationSummary,
    enabled: currentStepKey === "location"
  });

  const updateTicketType = useCallback((ticketTypeId: string, patch: Partial<EventTicketType>) => {
    setTicketTypes((previous) =>
      previous.map((ticketType, index) =>
        ticketType.id === ticketTypeId
          ? {
              ...ticketType,
              ...patch,
              sortOrder: index,
              updatedAt: new Date()
            }
          : { ...ticketType, sortOrder: index }
      )
    );
  }, []);

  const addTicketType = useCallback(() => {
    setTicketTypes((previous) => {
      if (previous.length >= MAX_TICKET_TYPES) {
        return previous;
      }
      const nextType = createEditableTicketType({
        id: createLocalId(),
        sortOrder: previous.length,
        name: "",
        description: "",
        priceCents:
          minimumTicketTypePriceCents && minimumTicketTypePriceCents >= MIN_TICKET_PRICE_CENTS
            ? minimumTicketTypePriceCents
            : MIN_TICKET_PRICE_CENTS
      });
      return [...previous, nextType].map((ticketType, index) => ({
        ...ticketType,
        sortOrder: index
      }));
    });
    setErrors((prev) => ({ ...prev, ticketTypes: "" }));
  }, [createEditableTicketType, minimumTicketTypePriceCents]);

  const removeTicketType = useCallback((ticketTypeId: string) => {
    setTicketTypes((previous) => {
      if (previous.length <= 1) {
        return previous;
      }
      return previous
        .filter((ticketType) => ticketType.id !== ticketTypeId)
        .map((ticketType, index) => ({
          ...ticketType,
          sortOrder: index,
          updatedAt: new Date()
        }));
    });
  }, []);

  useEffect(() => {
    if (!reconcileHostPromoEligibility || !user?.uid) {
      return;
    }

    void reconcileHostPromoEligibility({}).catch((promoError) => {
      console.warn("[CreateTailgateWizard] Failed to reconcile promo eligibility", promoError);
    });
  }, [reconcileHostPromoEligibility, user?.uid]);

  useEffect(() => {
    if (stepIndex < activeWizardSteps.length) return;
    setStepIndex(Math.max(activeWizardSteps.length - 1, 0));
  }, [activeWizardSteps.length, stepIndex]);

  useEffect(() => {
    if (visibilityType === "open_paid") {
      if (ticketTypes.length === 0) {
        setTicketTypes([createEditableTicketType()]);
      }
      return;
    }

    if (ticketSalesCutoffDaysInput !== "0") {
      setTicketSalesCutoffDaysInput("0");
      setErrors((prev) => ({
        ...prev,
        ticketSalesCutoffDaysInput: "",
        ticketTypes: ""
      }));
    }
  }, [
    createEditableTicketType,
    ticketSalesCutoffDaysInput,
    ticketTypes.length,
    visibilityType
  ]);

  useEffect(() => {
    if (!editingTimelineId && timelineSteps.length === 0 && eventTime) {
      setTimelineStartTime(eventTime);
    }
  }, [editingTimelineId, eventTime, timelineSteps.length]);

  useEffect(() => {
    if (quizCreationAllowed) return;
    if (!quizEnabled) return;
    setQuizEnabled(false);
    setQuizTitleError("");
    setQuizErrors({});
    setQuizValidationMessage(null);
    setErrors((prev) => {
      if (!prev.quizEnabled) return prev;
      const next = { ...prev };
      delete next.quizEnabled;
      return next;
    });
  }, [quizCreationAllowed, quizEnabled]);

  useEffect(() => {
    coverImageDraftsRef.current = coverImageDrafts;
  }, [coverImageDrafts]);

  useEffect(() => {
    return () => {
      coverImageDraftsRef.current.forEach((draft) => {
        URL.revokeObjectURL(draft.previewUrl);
      });
    };
  }, []);

  const resolveAddressToCoords = async () => {
    const query = locationSummary.trim();
    if (!query) return null;
    if (!MAPS_API_KEY) return null;
    const requestVersion = ++locationRequestVersion.current;
    setResolvingLocation(true);
    try {
      const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
      url.searchParams.set("address", query);
      url.searchParams.set("key", MAPS_API_KEY);

      const response = await fetch(url.toString(), {
        headers: {
          Accept: "application/json"
        }
      });
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        status?: string;
        results?: Array<{
          formatted_address?: string;
          place_id?: string;
          address_components?: Array<Record<string, unknown>>;
          geometry?: { location?: { lat?: number; lng?: number } };
        }>;
      };
      if (requestVersion !== locationRequestVersion.current || payload.status !== "OK") return null;
      const first = payload.results?.[0];
      const lat = first?.geometry?.location?.lat;
      const lng = first?.geometry?.location?.lng;
      if (
        typeof lat !== "number" ||
        !Number.isFinite(lat) ||
        typeof lng !== "number" ||
        !Number.isFinite(lng)
      ) {
        return null;
      }
      const label = first?.formatted_address ?? query;
      const next: LatLng = { lat, lng };
      setLocationCoords(next);
      setLocationRecord((prev) =>
        prev
          ? {
              ...prev,
              label: prev.label ?? label,
              formatted: prev.formatted ?? label,
              formattedAddress: prev.formattedAddress ?? label,
              displayAddress: prev.displayAddress ?? label,
              address: prev.address ?? label,
              text: prev.text ?? label,
              description: prev.description ?? label,
              name: prev.name ?? label,
              mainText: prev.mainText ?? label,
              placeId: prev.placeId ?? first?.place_id,
              addressComponents: prev.addressComponents ?? first?.address_components,
              lat: next.lat,
              lng: next.lng
            }
          : {
              label,
              description: label,
              displayAddress: label,
              formatted: label,
              formattedAddress: label,
              address: label,
              text: label,
              name: label,
              mainText: label,
              placeId: first?.place_id,
              addressComponents: first?.address_components,
              lat: next.lat,
              lng: next.lng
            }
      );
      setLocationSummary(label);
      setLocationInputFocused(false);
      clearFieldError("locationSummary");
      clearLocationSuggestions();
      return next;
    } catch (error) {
      console.error("Failed to resolve address", error);
      return null;
    } finally {
      if (requestVersion === locationRequestVersion.current) setResolvingLocation(false);
    }
  };

  const handleSelectLocationSuggestion = async (
    place: {
      placeId: string;
      description: string;
      primaryText: string;
      secondaryText?: string;
      reference?: string;
      types?: string[];
      terms?: Array<{ value: string; offset?: number }>;
    }
  ) => {
    const requestVersion = ++locationRequestVersion.current;
    setResolvingLocation(true);
    try {
      const resolved = await resolveLocationSuggestion(place);
      if (requestVersion !== locationRequestVersion.current) return;
      const locationPayload: LocationRecord = {
        label: resolved?.label ?? place.primaryText,
        description: place.description,
        displayAddress: resolved?.formattedAddress ?? place.description,
        formatted: resolved?.formattedAddress ?? place.description,
        formattedAddress: resolved?.formattedAddress,
        address: resolved?.formattedAddress ?? place.description,
        text: place.description,
        shortAddress: place.secondaryText,
        name: resolved?.name ?? place.primaryText,
        mainText: place.primaryText,
        secondaryText: place.secondaryText,
        placeId: place.placeId,
        reference: place.reference,
        types: place.types,
        terms: place.terms,
        addressComponents: resolved?.addressComponents,
        lat: resolved?.lat,
        lng: resolved?.lng
      };
      setLocationRecord(locationPayload);

      if (!resolved) {
        setLocationSummary(place.description);
        setLocationCoords(null);
        return;
      }

      setLocationSummary(resolveLocationLabel(locationPayload) || resolved.label);
      setLocationCoords({ lat: resolved.lat, lng: resolved.lng });
      clearFieldError("locationSummary");
      clearLocationSuggestions();
      setLocationInputFocused(false);
    } finally {
      if (requestVersion === locationRequestVersion.current) setResolvingLocation(false);
    }
  };

  const clearFieldError = useCallback((key: string) => {
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const clearQuizValidation = () => {
    setQuizTitleError("");
    setQuizErrors({});
    setQuizValidationMessage(null);
    clearFieldError("quizEnabled");
  };

  const applyVisibilitySelection = (next: VisibilityType) => {
    if (next !== "private") {
      setGuests([]);
      setSelectedContactIds([]);
      setContactModalOpen(false);
      setManualGuestName("");
      setManualGuestPhone("");
      clearFieldError("manualGuestName");
      clearFieldError("manualGuestPhone");
      clearFieldError("guestPlusLimit");
      setQuizEnabled(false);
      clearQuizValidation();
    }
    if (next !== "open_paid") {
      setTicketSalesCutoffDaysInput("0");
      clearFieldError("ticketSalesCutoffDaysInput");
    }
    setVisibilityType(next);
  };

  const updateQuizQuestionText = (text: string) => {
    setQuizQuestions((prev) => {
      const next = [...prev];
      const target = next[currentQuizQuestionIndex];
      if (!target) return prev;
      next[currentQuizQuestionIndex] = {
        ...target,
        questionText: text
      };
      return next;
    });

    setQuizErrors((prev) => {
      const next = { ...prev };
      const current = next[currentQuizQuestionIndex];
      if (!current?.questionText || !text.trim()) return prev;
      const updated: QuizQuestionError = { ...current };
      delete updated.questionText;
      if (Object.keys(updated).length === 0) {
        delete next[currentQuizQuestionIndex];
      } else {
        next[currentQuizQuestionIndex] = updated;
      }
      return next;
    });
    setQuizValidationMessage(null);
  };

  const updateQuizChoiceText = (choiceId: string, text: string) => {
    setQuizQuestions((prev) => {
      const next = [...prev];
      const target = next[currentQuizQuestionIndex];
      if (!target) return prev;
      next[currentQuizQuestionIndex] = {
        ...target,
        choices: target.choices.map((choice) =>
          choice.id === choiceId
            ? {
                ...choice,
                text
              }
            : choice
        )
      };
      return next;
    });

    setQuizErrors((prev) => {
      const next = { ...prev };
      const current = next[currentQuizQuestionIndex];
      const choiceErrors = current?.choices;
      if (!choiceErrors?.[choiceId] || !text.trim()) return prev;
      const updatedChoiceErrors = { ...choiceErrors };
      delete updatedChoiceErrors[choiceId];
      const updated: QuizQuestionError = {
        ...current,
        choices: Object.keys(updatedChoiceErrors).length > 0 ? updatedChoiceErrors : undefined
      };
      if (!updated.choices && !updated.correctChoiceId && !updated.questionText) {
        delete next[currentQuizQuestionIndex];
      } else {
        next[currentQuizQuestionIndex] = updated;
      }
      return next;
    });
    setQuizValidationMessage(null);
  };

  const setQuizCorrectChoice = (choiceId: string) => {
    setQuizQuestions((prev) => {
      const next = [...prev];
      const target = next[currentQuizQuestionIndex];
      if (!target) return prev;
      next[currentQuizQuestionIndex] = {
        ...target,
        correctChoiceId: choiceId
      };
      return next;
    });

    setQuizErrors((prev) => {
      const next = { ...prev };
      const current = next[currentQuizQuestionIndex];
      if (!current?.correctChoiceId) return prev;
      const updated: QuizQuestionError = { ...current };
      delete updated.correctChoiceId;
      if (!updated.choices && !updated.questionText) {
        delete next[currentQuizQuestionIndex];
      } else {
        next[currentQuizQuestionIndex] = updated;
      }
      return next;
    });
    setQuizValidationMessage(null);
  };

  const isQuizQuestionComplete = (question: QuizQuestion): boolean => {
    if (!question.questionText.trim()) return false;
    if (question.choices.some((choice) => !choice.text.trim())) return false;
    if (!question.correctChoiceId) return false;
    return true;
  };

  const setQuizQuestionType = (type: "multiple" | "truefalse") => {
    setQuizQuestions((prev) => {
      const next = [...prev];
      const target = next[currentQuizQuestionIndex];
      if (!target) return prev;
      next[currentQuizQuestionIndex] = {
        ...target,
        type,
        choices:
          type === "truefalse"
            ? [
                { id: "true", text: "True" },
                { id: "false", text: "False" }
              ]
            : [
                { id: "a", text: "" },
                { id: "b", text: "" },
                { id: "c", text: "" },
                { id: "d", text: "" }
              ],
        correctChoiceId: type === "truefalse" ? "true" : null
      };
      return next;
    });
    setQuizErrors((prev) => {
      const next = { ...prev };
      delete next[currentQuizQuestionIndex];
      return next;
    });
    setQuizValidationMessage(null);
  };

  const handleAddQuizQuestion = () => {
    if (quizQuestions.length >= MAX_QUIZ_QUESTIONS) {
      setQuizValidationMessage(`Maximum of ${MAX_QUIZ_QUESTIONS} questions allowed.`);
      return;
    }
    const newQuestion = createEmptyQuizQuestion(quizQuestions);
    setQuizQuestions((prev) => [...prev, newQuestion]);
    setCurrentQuizQuestionIndex(quizQuestions.length);
    setQuizValidationMessage(null);
  };

  const handleDeleteCurrentQuizQuestion = () => {
    if (quizQuestions.length === 1) {
      setQuizQuestions([createEmptyQuizQuestion([])]);
      setCurrentQuizQuestionIndex(0);
      setQuizErrors({});
      setQuizValidationMessage(null);
      return;
    }

    const deleteIndex = currentQuizQuestionIndex;
    const nextQuestions = quizQuestions.filter((_, index) => index !== deleteIndex);
    setQuizQuestions(nextQuestions);
    setQuizErrors((prev) => {
      const next: Record<number, QuizQuestionError> = {};
      Object.entries(prev).forEach(([indexKey, value]) => {
        const index = Number(indexKey);
        if (index < deleteIndex) {
          next[index] = value;
        } else if (index > deleteIndex) {
          next[index - 1] = value;
        }
      });
      return next;
    });
    setCurrentQuizQuestionIndex(
      deleteIndex >= nextQuestions.length ? nextQuestions.length - 1 : deleteIndex
    );
    setQuizValidationMessage(null);
  };

  const validateQuiz = (): boolean => {
    let valid = true;
    const nextErrors: Record<number, QuizQuestionError> = {};
    const normalizedTitle = quizTitle.trim();

    setQuizValidationMessage(null);

    if (!normalizedTitle) {
      setQuizTitleError("Quiz name is required.");
      valid = false;
    } else {
      setQuizTitleError("");
    }

    const filledQuestions = quizQuestions.filter((question) => question.questionText.trim() !== "");

    if (filledQuestions.length === 0) {
      setQuizValidationMessage("Please add at least one question.");
      setQuizErrors({});
      return false;
    }

    if (filledQuestions.length > MAX_QUIZ_QUESTIONS) {
      setQuizValidationMessage(`Maximum of ${MAX_QUIZ_QUESTIONS} questions allowed.`);
      setQuizErrors({});
      return false;
    }

    filledQuestions.forEach((question, questionOrder) => {
      const questionIndex = quizQuestions.findIndex((value) => value.id === question.id);
      if (questionIndex < 0) return;

      if (!question.questionText.trim()) {
        nextErrors[questionIndex] = {
          ...(nextErrors[questionIndex] ?? {}),
          questionText: `Question ${questionOrder + 1} text is required.`
        };
        valid = false;
      }

      const choiceErrors: Record<string, string> = {};
      question.choices.forEach((choice) => {
        if (!choice.text.trim()) {
          choiceErrors[choice.id] = `Choice ${choice.id.toUpperCase()} is required.`;
          valid = false;
        }
      });
      if (Object.keys(choiceErrors).length > 0) {
        nextErrors[questionIndex] = {
          ...(nextErrors[questionIndex] ?? {}),
          choices: choiceErrors
        };
      }

      if (!question.correctChoiceId) {
        nextErrors[questionIndex] = {
          ...(nextErrors[questionIndex] ?? {}),
          correctChoiceId: `Please select a correct answer for question ${questionOrder + 1}.`
        };
        valid = false;
      }
    });

    setQuizErrors(nextErrors);
    return valid;
  };

  const removeCoverImageDraft = (draftId: string) => {
    setCoverImageDrafts((prev) => {
      const removed = prev.find((draft) => draft.id === draftId);
      if (removed) {
        URL.revokeObjectURL(removed.previewUrl);
      }
      return prev.filter((draft) => draft.id !== draftId);
    });
    clearFieldError("coverImageFiles");
  };

  const handleCoverImagesSelected = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (selectedFiles.length === 0) return;

    if (coverImageDrafts.length >= MAX_COVER_IMAGES) {
      setErrors((prev) => ({
        ...prev,
        coverImageFiles: `You can upload up to ${MAX_COVER_IMAGES} cover photos.`
      }));
      return;
    }

    const availableSlots = MAX_COVER_IMAGES - coverImageDrafts.length;
    const validImageFiles = selectedFiles.filter((file) => file.type.startsWith("image/"));
    const oversizedFiles = validImageFiles.filter(
      (file) => file.size > MAX_COVER_IMAGE_SIZE_BYTES
    );
    const acceptedFiles = validImageFiles
      .filter((file) => file.size <= MAX_COVER_IMAGE_SIZE_BYTES)
      .slice(0, availableSlots);

    if (acceptedFiles.length > 0) {
      const nextDrafts = acceptedFiles.map((file) => ({
        id: createLocalId(),
        file,
        previewUrl: URL.createObjectURL(file)
      }));
      setCoverImageDrafts((prev) => [...prev, ...nextDrafts]);
    }

    const rejectedFileCount = selectedFiles.length - validImageFiles.length;
    const skippedForLimitCount = Math.max(
      0,
      validImageFiles.length - oversizedFiles.length - acceptedFiles.length
    );
    if (rejectedFileCount > 0 || oversizedFiles.length > 0 || skippedForLimitCount > 0) {
      const messageParts: string[] = [];
      if (rejectedFileCount > 0) {
        messageParts.push("Only image files are allowed.");
      }
      if (oversizedFiles.length > 0) {
        messageParts.push("Each photo must be 10MB or less.");
      }
      if (skippedForLimitCount > 0) {
        messageParts.push(`You can upload up to ${MAX_COVER_IMAGES} cover photos.`);
      }
      setErrors((prev) => ({
        ...prev,
        coverImageFiles: messageParts.join(" ")
      }));
      return;
    }

    clearFieldError("coverImageFiles");
  };

  const handleVisibilitySelect = (next: VisibilityType) => {
    clearFieldError("visibilityType");
    if (next === "open_paid" && payoutAccountLoading && visibilityType !== "open_paid") {
      setErrors((prev) => ({
        ...prev,
        visibilityType: "Checking payout setup. Try again in a moment."
      }));
      return;
    }
    if (next === "open_paid" && !payoutReady && visibilityType !== "open_paid") {
      setPayoutSetupError(null);
      setPayoutModalOpen(true);
      return;
    }
    if (next === "open_paid" && visibilityType !== "open_paid") {
      setPaidFeeModalOpen(true);
      return;
    }
    applyVisibilitySelection(next);
  };

  const acknowledgePaidFee = () => {
    setPaidFeeModalOpen(false);
    applyVisibilitySelection("open_paid");
  };

  const handlePayoutSetup = async () => {
    if (!user?.uid) {
      setPayoutSetupError("You must be logged in to set up payouts.");
      return;
    }
    if (!firebaseFunctions) {
      setPayoutSetupError("Functions are not configured in this environment.");
      return;
    }

    setPayoutSetupLoading(true);
    setPayoutSetupError(null);
    try {
      const createLink = httpsCallable(firebaseFunctions, "createConnectOnboardingLink");
      const result = await createLink({
        returnUrl: connectReturnUrl,
        refreshUrl: connectRefreshUrl
      });
      const url = (result.data as { url?: string } | null)?.url;
      if (!url || typeof url !== "string") {
        throw new Error("Missing onboarding URL");
      }
      const newTab = window.open(url, "_blank", "noopener,noreferrer");
      if (!newTab) {
        window.location.assign(url);
      }
    } catch (error) {
      console.error("Failed to start Stripe onboarding", error);
      setPayoutSetupError("Unable to start payout setup. Try again.");
      setPayoutSetupLoading(false);
    }
  };

  const validateTicketTypesForForm = () => {
    const nextErrors: Record<string, string> = {};
    if (ticketTypes.length < 1) {
      nextErrors.ticketTypes = "Add at least 1 ticket type.";
      return nextErrors;
    }
    if (ticketTypes.length > MAX_TICKET_TYPES) {
      nextErrors.ticketTypes = `You can add up to ${MAX_TICKET_TYPES} ticket types.`;
      return nextErrors;
    }

    ticketTypes.forEach((ticketType, index) => {
      const typeName = sanitizeTicketTypeName(ticketType.name);
      if (!typeName) {
        nextErrors[`ticketTypeName_${ticketType.id}`] = "Ticket type name is required.";
      }
      if (
        !Number.isFinite(ticketType.priceCents) ||
        ticketType.priceCents < MIN_TICKET_PRICE_CENTS
      ) {
        nextErrors[`ticketTypePrice_${ticketType.id}`] = "Minimum price is $25.00";
      }
      if (
        typeof ticketType.quantityAvailable !== "number" ||
        !Number.isFinite(ticketType.quantityAvailable) ||
        ticketType.quantityAvailable < 1
      ) {
        nextErrors[`ticketTypeCapacity_${ticketType.id}`] = "Ticket capacity is required.";
      }
      if (index >= MAX_TICKET_TYPES) {
        nextErrors.ticketTypes = `You can add up to ${MAX_TICKET_TYPES} ticket types.`;
      }
    });

    return nextErrors;
  };

  const validateStep = (stepKey: WizardStep["key"]) => {
    const nextErrors: Record<string, string> = {};

    if (stepKey === "type") {
      if (visibilityType === "open_paid" && payoutAccountLoading) {
        nextErrors.visibilityType = "Still checking payout setup. Try again in a moment.";
      } else if (visibilityType === "open_paid" && !payoutReady) {
        nextErrors.visibilityType = "Set up payouts to host paid tailgates.";
      }
    }

    if (stepKey === "tickets" && visibilityType === "open_paid") {
      Object.assign(nextErrors, validateTicketTypesForForm());
      if (parseTicketSalesCutoffDaysInput(ticketSalesCutoffDaysInput) === null) {
        nextErrors.ticketSalesCutoffDaysInput = "Use a whole number from 0 to 365.";
      }
    }

    if (stepKey === "details") {
      if (!eventName.trim()) nextErrors.eventName = "Event name is required.";
      if (!eventDate) nextErrors.eventDate = "Date is required.";
      if (!eventTime) nextErrors.eventTime = "Time is required.";
      if (!eventEndTime) nextErrors.eventEndTime = "End time is required.";
      if (!eventDescription.trim()) nextErrors.eventDescription = "Description is required.";
      if (eventDate && eventTime) {
        const startDateTimeError = getStartDateTimeError(eventDate, eventTime);
        if (startDateTimeError && eventZone.confirmed) {
          nextErrors.eventTime = startDateTimeError;
        }
      }
      if (eventDate && eventTime && eventEndTime && !nextErrors.eventTime) {
        const endDateTime = toEndDateTime(eventDate, eventTime, eventEndTime);
        if (!endDateTime) {
          nextErrors.eventEndTime = TIME_ZONE_DATE_ERROR;
        }
      }
    }

    if (stepKey === "location") {
      if (!locationSummary.trim()) nextErrors.locationSummary = "Location is required.";
      if (!eventZone.confirmed) nextErrors.timeZone = "Confirm the event timezone before continuing.";
    }

    if (stepKey === "invite") {
      if (visibilityType === "private" && allowGuestPlusOnInvite) {
        const parsedLimit = parseGuestPlusLimitInput(maxAdditionalGuestsPerInvite);
        if (!parsedLimit) {
          nextErrors.guestPlusLimit = "Enter at least 1 additional guest.";
        }
      }
      clearFieldError("quizEnabled");
      if (quizEnabled) {
        if (!quizCreationAllowed) {
          nextErrors.quizEnabled = "Quiz creation is available for invite-only events.";
        } else if (!validateQuiz()) {
          nextErrors.quizEnabled = "Complete quiz details before continuing.";
        }
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors((prev) => ({ ...prev, ...nextErrors }));
      return false;
    }

    return true;
  };

  const handleNext = async () => {
    if (advancingRef.current) return;
    setSuccessMessage(null);
    if (currentStepKey === "location" && !locationCoords && locationSummary.trim() && !resolvingLocation) {
      advancingRef.current = true;
      setAdvancing(true);
      try {
        const coords = await resolveAddressToCoords();
        if (coords) return;
        if (requiresDiscoverableLocation(visibilityType)) {
          setErrors((prev) => ({ ...prev, locationSummary: OPEN_TAILGATE_LOCATION_ERROR }));
          requestAnimationFrame(() => document.querySelector<HTMLElement>(".create-wizard-body .create-wizard-error")?.scrollIntoView({ block: "center" }));
          return;
        }
      } finally {
        advancingRef.current = false;
        setAdvancing(false);
      }
    }
    if (!validateStep(currentStepKey)) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".create-wizard-body .create-wizard-error")?.scrollIntoView({ block: "center" }));
      return;
    }
    if (currentStepKey === "location" && !validateStep("details")) {
      setStepIndex(activeWizardSteps.findIndex((step) => step.key === "details"));
      return;
    }
    setStepIndex((current) => Math.min(current + 1, activeWizardSteps.length - 1));
  };

  const handleBack = () => {
    setSuccessMessage(null);
    setStepIndex((current) => Math.max(current - 1, 0));
  };

  const resetTimelineForm = useCallback(() => {
    setEditingTimelineId(null);
    setTimelineTitle("");
    setTimelineDescription("");
    setTimelineStartTime(eventTime || "09:00");
    setTimelineDurationHours("0");
    setTimelineDurationMinutes("0");
    setTimelineDurationSeconds("0");
    clearFieldError("timelineTitle");
    clearFieldError("timelineStartTime");
  }, [eventTime, clearFieldError]);

  const handleSaveTimelineStep = () => {
    const nextTitle = timelineTitle.trim();
    const nextStartTime = timelineStartTime.trim();
    const durationHours = parseDurationPart(timelineDurationHours);
    const durationMinutes = parseDurationPart(timelineDurationMinutes);
    const durationSeconds = parseDurationPart(timelineDurationSeconds);
    const nextErrors: Record<string, string> = {};

    if (!nextTitle) {
      nextErrors.timelineTitle = "Timeline step title is required.";
    }
    if (!/^\d{2}:\d{2}$/.test(nextStartTime)) {
      nextErrors.timelineStartTime = "Start time is required.";
    }

    const startDateTime = toStartDateTime(eventDate, eventTime);
    if (!startDateTime) {
      nextErrors.timelineStartTime = "Set event date/time before adding timeline steps.";
    } else if (
      !buildTimelineWindow(
        startDateTime,
        nextStartTime,
        durationHours,
        durationMinutes,
        durationSeconds
      )
    ) {
      nextErrors.timelineStartTime = "Timeline start time is invalid.";
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors((prev) => ({ ...prev, ...nextErrors }));
      return;
    }

    const nextStep: TimelineDraftStep = {
      id: editingTimelineId ?? createLocalId(),
      title: nextTitle,
      description: timelineDescription.trim(),
      startTime: nextStartTime,
      durationHours,
      durationMinutes,
      durationSeconds
    };

    setTimelineSteps((prev) => {
      const next = editingTimelineId
        ? prev.map((step) => (step.id === editingTimelineId ? nextStep : step))
        : [...prev, nextStep];
      return next.sort((left, right) => left.startTime.localeCompare(right.startTime));
    });
    resetTimelineForm();
  };

  const editTimelineStep = (step: TimelineDraftStep) => {
    setEditingTimelineId(step.id);
    setTimelineTitle(step.title);
    setTimelineDescription(step.description);
    setTimelineStartTime(step.startTime);
    setTimelineDurationHours(String(step.durationHours));
    setTimelineDurationMinutes(String(step.durationMinutes));
    setTimelineDurationSeconds(String(step.durationSeconds));
    clearFieldError("timelineTitle");
    clearFieldError("timelineStartTime");
  };

  const removeTimelineStep = (timelineId: string) => {
    setTimelineSteps((prev) => prev.filter((step) => step.id !== timelineId));
    if (editingTimelineId === timelineId) {
      resetTimelineForm();
    }
  };

  const addManualGuest = () => {
    const name = manualGuestName.trim();
    const phone = manualGuestPhone.trim();
    const nextErrors: Record<string, string> = {};

    if (!name) nextErrors.manualGuestName = "Guest name is required.";
    if (!/^\(\d{3}\) \d{3}-\d{4}$/.test(phone)) {
      nextErrors.manualGuestPhone = "Use format (555) 555-5555.";
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors((prev) => ({ ...prev, ...nextErrors }));
      return;
    }

    setGuests((prev) => [...prev, { id: createLocalId(), name, phone }]);
    setManualGuestName("");
    setManualGuestPhone("");
    clearFieldError("manualGuestName");
    clearFieldError("manualGuestPhone");
  };

  const removeGuest = (id: string) => {
    setGuests((prev) => prev.filter((guest) => guest.id !== id));
  };

  const toggleContactSelection = (id: string) => {
    setSelectedContactIds((prev) =>
      prev.includes(id) ? prev.filter((value) => value !== id) : [...prev, id]
    );
  };

  const applySelectedContacts = () => {
    const selected = seededContacts.filter((contact) => selectedContactIds.includes(contact.id));
    setGuests((prev) => {
      const map = new Map(prev.map((guest) => [guest.phone, guest]));
      selected.forEach((contact) => {
        map.set(contact.phone, { id: contact.id, name: contact.name, phone: contact.phone });
      });
      return Array.from(map.values());
    });
    setContactModalOpen(false);
  };

  const handleCreateTailgate = async () => {
    if (saving) return;
    const stepsToValidate = activeWizardSteps.filter((step) => step.key !== "review");
    const stepValidity = stepsToValidate.map((step) => validateStep(step.key));
    const firstInvalidStep = stepValidity.findIndex((isValid) => !isValid);
    if (firstInvalidStep !== -1) {
      setStepIndex(firstInvalidStep);
      return;
    }

    if (!user?.uid) {
      setErrors((prev) => ({ ...prev, submit: "You must be logged in to create a tailgate." }));
      return;
    }

    const startDateTimeError = getStartDateTimeError(eventDate, eventTime);
    if (startDateTimeError) {
      setErrors((prev) => ({
        ...prev,
        eventTime: startDateTimeError,
        submit: "Fix the event start time before creating the tailgate."
      }));
      setStepIndex(activeWizardSteps.findIndex((step) => step.key === "details"));
      return;
    }
    const startDateTime = toStartDateTime(eventDate, eventTime);
    if (!startDateTime) {
      setErrors((prev) => ({ ...prev, submit: "Date/time is invalid." }));
      return;
    }
    const endDateTime = toEndDateTime(eventDate, eventTime, eventEndTime);
    if (!endDateTime) {
      setErrors((prev) => ({ ...prev, submit: "End time is invalid." }));
      return;
    }

    setSaving(true);
    clearFieldError("submit");

    if (visibilityType === "open_paid") {
      if (payoutAccountLoading) {
        setErrors((prev) => ({
          ...prev,
          submit: "Still checking payout setup. Try again in a moment."
        }));
        setSaving(false);
        return;
      }
      if (!payoutReady) {
        setPayoutSetupError("Set up payouts to create a paid tailgate.");
        setPayoutModalOpen(true);
        setSaving(false);
        return;
      }
    }

    let resolvedCoords = locationCoords;
    if (!resolvedCoords && requiresDiscoverableLocation(visibilityType)) {
      resolvedCoords = await resolveAddressToCoords();
    }
    if (requiresDiscoverableLocation(visibilityType) && !resolvedCoords) {
      setErrors((prev) => ({
        ...prev,
        locationSummary: OPEN_TAILGATE_LOCATION_ERROR
      }));
      setSaving(false);
      return;
    }

    const capacity = calculatedEventCapacity;
    const trimmedLocation = locationSummary.trim();
    const locationPayload = buildLocationPayload(locationRecord, trimmedLocation, resolvedCoords);
    const normalizedLocationSummary = resolveLocationLabel(locationPayload) || trimmedLocation;
    const normalizedQuizQuestions = filledQuizQuestions.map((question) => ({
      id: question.id,
      questionText: question.questionText.trim(),
      choices: question.choices.map((choice) => ({
        id: choice.id,
        text: choice.text.trim()
      })),
      correctChoiceId: question.correctChoiceId,
      type: question.type
    }));
    const quizUsed =
      quizEnabled &&
      quizTitle.trim().length > 0 &&
      normalizedQuizQuestions.length > 0;
    let uploadedCoverImageUrls: string[] = [];

    if (coverImageDrafts.length > 0 && db) {
      if (!storage) {
        setErrors((prev) => ({
          ...prev,
          submit: "Image upload is unavailable right now."
        }));
        setSaving(false);
        return;
      }

      try {
        uploadedCoverImageUrls = await uploadCoverImagesForTailgate(user.uid, coverImageDrafts);
      } catch (uploadError) {
        console.error("Failed to upload cover images", uploadError);
        setErrors((prev) => ({
          ...prev,
          submit: "Unable to upload cover photos. Please try again."
        }));
        setSaving(false);
        return;
      }
    } else if (coverImageDrafts.length > 0 && !db) {
      console.warn("Cover images were selected, but Firestore is not configured.");
    }

    let hostName = firstString(user.displayName) ?? "";
    if (db) {
      try {
        const hostProfile = await getDoc(doc(db, "users", user.uid));
        if (hostProfile.exists()) {
          const hostData = hostProfile.data() as Record<string, unknown>;
          hostName =
            firstString(hostData.displayName, hostData.name, hostData.fullName, hostName) ??
            hostName;
        }
      } catch (error) {
        console.warn("Failed to resolve host profile for new tailgate", error);
      }
    }

    const payload: Record<string, unknown> = {
      eventName: eventName.trim(),
      name: eventName.trim(),
      description: eventDescription.trim(),
      ...(publicTeam && { teamName: publicTeam }),
      ...(publicStadium && { stadiumName: publicStadium }),
      visibilityType,
      hasEventFeed: true,
      startDateTime,
      endDateTime,
      timeZone,
      timeZoneSource: eventZone.source,
      creatorTimeZone: deviceTimeZone(),
      dateTime: startDateTime,
      eventEndTime,
      locationSummary: normalizedLocationSummary,
      location: locationPayload,
      locationCoords: resolvedCoords,
      expectations,
      attendees: guestInvitesEnabled
        ? guests.map((guest) => ({
            id: createLocalId(),
            token: createLocalId(),
            name: guest.name,
            phone: guest.phone,
            status: "Pending"
        }))
        : [],
      hostUserId: user.uid,
      hostId: user.uid,
      hostName,
      hostEmail: user.email ?? "",
      eventTargetTime: startDateTime,
      timelineEnabled,
      schedulePublished: false,
      status: "upcoming",
      createdVia: "web",
      metadata: {
        createdViaWebsite: true,
        createdPlatform: "website"
      },
      createdAt: new Date()
    };

    if (visibilityType === "private") {
      payload.inviteDeliveryMode = sendInvitationsLater ? "manual" : "automatic";
      payload.draftInvitees = sendInvitationsLater ? payload.attendees : [];
      if (sendInvitationsLater) payload.attendees = [];
      const parsedPlusLimit = parseGuestPlusLimitInput(maxAdditionalGuestsPerInvite);
      payload.allowGuestPlusOnInvite = allowGuestPlusOnInvite;
      payload.maxAdditionalGuestsPerInvite = allowGuestPlusOnInvite
        ? parsedPlusLimit ?? 1
        : 0;
    }

    if (uploadedCoverImageUrls.length > 0) {
      const primaryCover = uploadedCoverImageUrls[0];
      payload.coverImageUrl = primaryCover;
      payload.coverPhotoUrl = primaryCover;
      payload.imageUrl = primaryCover;
      payload.coverImageUrls = uploadedCoverImageUrls;
      payload.cover = {
        url: primaryCover,
        imageUrl: primaryCover,
        downloadUrl: primaryCover
      };
      payload.media = {
        coverImageUrl: primaryCover,
        coverImageUrls: uploadedCoverImageUrls,
        imageUrl: primaryCover
      };
    }

    if (visibilityType === "open_paid") {
      const ticketTypeValidationErrors = validateTicketTypesForForm();
      if (Object.keys(ticketTypeValidationErrors).length > 0) {
        setErrors((prev) => ({ ...prev, ...ticketTypeValidationErrors }));
        setSaving(false);
        return;
      }

      const now = new Date();
      const normalizedTicketTypes = ticketTypes
        .slice(0, MAX_TICKET_TYPES)
        .map((ticketType, index) => ({
          ...ticketType,
          id: ticketType.id || createLocalId(),
          name: sanitizeTicketTypeName(ticketType.name),
          description: sanitizeTicketTypeDescription(ticketType.description),
          priceCents: ticketType.priceCents,
          currency: (ticketType.currency || "USD").toUpperCase(),
          quantityAvailable: ticketType.quantityAvailable ?? null,
          sortOrder: index,
          isActive: ticketType.isActive !== false,
          createdAt: ticketType.createdAt ?? now,
          updatedAt: now
        }));

      if (!hasRequiredTicketTypes(normalizedTicketTypes)) {
        setErrors((prev) => ({
          ...prev,
          ticketTypes: "Add at least 1 ticket type before publishing."
        }));
        setSaving(false);
        return;
      }

      const lowestPriceCents = resolveLowestTicketTypePriceCents(normalizedTicketTypes);
      if (!lowestPriceCents || lowestPriceCents < MIN_TICKET_PRICE_CENTS) {
        setErrors((prev) => ({
          ...prev,
          ticketTypes: "Each ticket type must be priced at $25 or more."
        }));
        setSaving(false);
        return;
      }

      const ticketSalesCloseDaysBefore =
        parseTicketSalesCutoffDaysInput(ticketSalesCutoffDaysInput) ?? 0;
      const ticketSalesCloseAt = new Date(
        startDateTime.getTime() - ticketSalesCloseDaysBefore * 24 * 60 * 60 * 1000
      );
      payload.ticketTypes = normalizedTicketTypes;
      payload.priceCents = lowestPriceCents;
      payload.currency = "USD";
      payload.platformFeePercent = hostPlatformFeePercent;
      if (capacity) {
        payload.capacity = capacity;
      }
      payload.visibilityRequiresPayment = true;
      payload.ticketSalesCloseDaysBefore = ticketSalesCloseDaysBefore;
      payload.ticketSalesCutoffDays = ticketSalesCloseDaysBefore;
      payload.ticketSalesCloseAt = ticketSalesCloseAt;
    }

    if (quizUsed) {
      payload.quiz = {
        title: quizTitle.trim(),
        questions: normalizedQuizQuestions
      };
    }

    try {
      let newId = `mock-${createLocalId()}`;
      if (db) {
        const created = await addDoc(collection(db, "tailgateEvents"), payload);
        newId = created.id;

        if (quizUsed) {
          await addDoc(collection(db, "tailgateEvents", newId, "quizzes"), {
            eventId: newId,
            title: quizTitle.trim(),
            questions: normalizedQuizQuestions,
            createdBy: user.uid,
            createdAt: new Date()
          });
        }

        if (timelineEnabled && timelineSteps.length > 0) {
          const scheduleCollection = collection(db, "tailgateEvents", newId, "schedule");
          await Promise.all(
            timelineSteps.map((step) => {
              const window = buildTimelineWindow(
                startDateTime,
                step.startTime,
                step.durationHours,
                step.durationMinutes,
                step.durationSeconds
              );
              if (!window) return Promise.resolve();

              return addDoc(scheduleCollection, {
                title: step.title,
                description: step.description,
                timestampStart: window.start,
                timestampEnd: window.end,
                createdAt: new Date()
              });
            })
          );
          await updateDoc(doc(db, "tailgateEvents", newId), {
            schedulePublished: false
          });
        }
      } else {
        console.warn("Firestore is not configured; tailgate saved locally only.");
      }
      setSuccessMessage("Tailgate created successfully.");
      const createdEvent: PromotionEvent = {
        id: newId,
        name: eventName.trim(),
        hostId: user.uid,
        hostName: hostName || "TailgateTime Host",
        coHostIds: [],
        visibilityType,
        startDateTime,
        endDateTime,
        timeZone,
        locationSummary: normalizedLocationSummary,
        coverImageUrl: uploadedCoverImageUrls[0]
      };
      navigate(`/tailgates/${newId}/created`, { replace: true, state: { event: createdEvent } });
    } catch (error) {
      console.error("Failed to create tailgate", error);
      setErrors((prev) => ({ ...prev, submit: "Unable to create tailgate. Try again." }));
    } finally {
      setSaving(false);
    }
  };

  const renderStepDetails = () => (
    <section className="create-wizard-stack">
      <div className="create-wizard-card">
        <div className="create-wizard-card-header">
          <h2>{`Step ${stepNumberFor("details")}: Event Details`}</h2>
        </div>

        <label className="input-label" htmlFor="event-name">Tailgate Event Name</label>
        <input
          id="event-name"
          className="text-input create-wizard-input"
          value={eventName}
          onChange={(event) => {
            setEventName(event.target.value);
            clearFieldError("eventName");
          }}
          placeholder="Football Tailgate Home Opener"
        />
        {errors.eventName ? <p role="alert" className="create-wizard-error">{errors.eventName}</p> : null}

        <label className="input-label" htmlFor="event-description">Description</label>
        <textarea
          id="event-description"
          className="text-input create-wizard-input create-wizard-textarea"
          value={eventDescription}
          onChange={(event) => {
            setEventDescription(event.target.value);
            clearFieldError("eventDescription");
          }}
          placeholder="What should guests know before they arrive?"
        />
        {errors.eventDescription ? (
          <p role="alert" className="create-wizard-error">{errors.eventDescription}</p>
        ) : null}
      </div>

      {visibilityType !== "private" && (
        <div className="create-wizard-card">
          <div className="create-wizard-card-header"><h2>Help fans find you</h2></div>
          <p className="create-wizard-detail-copy">These optional details help fans search in Discover.</p>
          <label className="input-label" htmlFor="event-team">Team or matchup</label>
          <input id="event-team" className="text-input create-wizard-input" maxLength={80}
            placeholder="Steelers" value={teamName} onChange={(event) => setTeamName(event.target.value)} />
          <label className="input-label" htmlFor="event-stadium">Stadium</label>
          <input id="event-stadium" className="text-input create-wizard-input" maxLength={80}
            placeholder="Acrisure Stadium" value={stadiumName} onChange={(event) => setStadiumName(event.target.value)} />
        </div>
      )}

      <div className="create-wizard-card">
        <div className="create-wizard-card-header"><h2>Schedule</h2><IconCalendar /></div>
        <div className="create-wizard-date-time">
          <div>
            <label className="input-label" htmlFor="event-date">Date</label>
            <input
              id="event-date"
              className="text-input create-wizard-input"
              type="date"
              min={eventZone.confirmed ? minimumEventDate : undefined}
              value={eventDate}
              onChange={(event) => {
                setEventDate(event.target.value);
                clearFieldError("eventDate");
                clearFieldError("eventTime");
              }}
            />
            {errors.eventDate ? <p role="alert" className="create-wizard-error">{errors.eventDate}</p> : null}
          </div>
          <div>
            <label className="input-label" htmlFor="event-time">Start Time</label>
            <input
              id="event-time"
              className="text-input create-wizard-input"
              type="time"
              min={eventZone.confirmed ? minimumEventTime : undefined}
              value={eventTime}
              onChange={(event) => {
                setEventTime(event.target.value);
                clearFieldError("eventTime");
              }}
            />
            {errors.eventTime ? <p role="alert" className="create-wizard-error">{errors.eventTime}</p> : null}
          </div>
          <div>
            <label className="input-label" htmlFor="event-end-time">End Time</label>
            <input
              id="event-end-time"
              className="text-input create-wizard-input"
              type="time"
              value={eventEndTime}
              onChange={(event) => {
                setEventEndTime(event.target.value);
                clearFieldError("eventEndTime");
              }}
            />
            {errors.eventEndTime ? <p role="alert" className="create-wizard-error">{errors.eventEndTime}</p> : null}
          </div>
        </div>

        <EventTimeZoneField zone={eventZone} />
      </div>

      <div className="create-wizard-card">
        <div className="create-wizard-cover-upload">
          <div className="create-wizard-cover-upload-header">
            <div>
              <p className="input-label">Cover Photos</p>
              <p className="meta-muted">
                Upload up to {MAX_COVER_IMAGES}. The first photo becomes the default cover.
              </p>
            </div>
            <button
              type="button"
              className="secondary-button"
              onClick={() => coverImageInputRef.current?.click()}
              disabled={coverImageDrafts.length >= MAX_COVER_IMAGES}
            >
              {coverImageDrafts.length >= MAX_COVER_IMAGES ? "Max reached" : "Add photos"}
            </button>
          </div>
          <input
            ref={coverImageInputRef}
            type="file"
            accept="image/*"
            multiple
            className="create-wizard-cover-upload-input"
            onChange={handleCoverImagesSelected}
          />
          {errors.coverImageFiles ? (
            <p role="alert" className="create-wizard-error">{errors.coverImageFiles}</p>
          ) : null}
          {coverImageDrafts.length > 0 ? (
            <div className="create-wizard-cover-grid">
              {coverImageDrafts.map((draft, index) => (
                <figure key={draft.id} className="create-wizard-cover-item">
                  <img src={draft.previewUrl} alt={`Cover ${index + 1}`} />
                  <figcaption>
                    <span>{index === 0 ? "Primary" : `Photo ${index + 1}`}</span>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => removeCoverImageDraft(draft.id)}
                    >
                      Remove
                    </button>
                  </figcaption>
                </figure>
              ))}
            </div>
          ) : (
            <p className="meta-muted">No cover photos selected yet.</p>
          )}
        </div>
      </div>

      <div className="create-wizard-card">
        <div className="create-wizard-card-header">
          <h2>What to expect</h2>
        </div>
        <p className="create-wizard-detail-copy">
          Choose what guests can count on at your tailgate.
        </p>
        <div className="create-wizard-detail-groups">
          {expectationGroups.map((group) => (
            <div key={group.key} className="create-wizard-detail-group">
              <div className="create-wizard-detail-group-header">
                <h3>{group.title}</h3>
                <p>{group.description}</p>
              </div>
              <div className="create-wizard-chip-grid">
                {group.options.map((option) => {
                  const active = expectations[option.key];
                  return (
                    <button
                      type="button"
                      key={option.key}
                      className={`create-wizard-chip ${active ? "active" : ""}`}
                      aria-pressed={active}
                      onClick={() =>
                        setExpectations((prev) => ({
                          ...prev,
                          [option.key]: !prev[option.key]
                        }))
                      }
                    >
                      <span aria-hidden="true">{active ? "✓" : "+"}</span> {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );

  const renderStepLocation = () => (
    <section className="create-wizard-card">
      <div className="create-wizard-card-header">
        <h2>{`Step ${stepNumberFor("location")}: Event Location`}</h2>
      </div>

      <label className="input-label" htmlFor="location-summary">Location</label>
      <div className="create-wizard-input-with-icon"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setLocationInputFocused(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.currentTarget.querySelector("input")?.focus();
            setLocationInputFocused(false);
          }
        }}>
        <input
          id="location-summary"
          className="text-input create-wizard-input"
          value={locationSummary}
          placeholder="Cameron Stadium, Garland Street, Bangor, Maine, USA"
          onChange={(event) => {
            locationRequestVersion.current += 1;
            setResolvingLocation(false);
            setLocationSummary(event.target.value);
            setLocationRecord(null);
            setLocationCoords(null);
            clearFieldError("locationSummary");
            setLocationInputFocused(true);
          }}
          onFocus={() => setLocationInputFocused(true)}
        />
        <IconLocation />
        {locationInputFocused && locationSummary.trim() && MAPS_API_KEY ? (
          <div className="places-suggestions create-wizard-places-suggestions">
            {locationSuggestionsLoading ? (
              <p className="places-suggestion-state">Searching places...</p>
            ) : locationSuggestions.length > 0 ? (
              locationSuggestions.map((place) => (
                <button
                  type="button"
                  key={place.placeId}
                  className="places-suggestion-button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    void handleSelectLocationSuggestion(place);
                  }}
                >
                  <span className="places-suggestion-primary">{place.primaryText}</span>
                  {place.secondaryText ? (
                    <span className="places-suggestion-secondary">{place.secondaryText}</span>
                  ) : null}
                </button>
              ))
            ) : (
              <p className="places-suggestion-state">No place matches found.</p>
            )}
          </div>
        ) : null}
      </div>
      {errors.locationSummary ? (
        <p role="alert" className="create-wizard-error">{errors.locationSummary}</p>
      ) : null}
      {requiresDiscoverableLocation(visibilityType) ? (
        <p className="create-wizard-helper">
          Open tailgates need a mapped location to appear in Discover on web and app.
        </p>
      ) : null}

      <EventTimeZoneField zone={eventZone} canConfirm />
      {errors.timeZone && !eventZone.confirmed ? <p role="alert" className="create-wizard-error">{errors.timeZone}</p> : null}
      <div className="create-wizard-map-actions">
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            void resolveAddressToCoords();
          }}
          disabled={resolvingLocation || !locationSummary.trim() || !MAPS_API_KEY}
        >
          {resolvingLocation ? "Finding map..." : "Find on map"}
        </button>
      </div>

      <div className="create-wizard-map-card">
        {mapUrl ? (
          <iframe
            title="Tailgate location preview"
            className="create-wizard-map-iframe"
            src={mapUrl}
          />
        ) : (
          <div className="create-wizard-map-placeholder">
            {MAPS_API_KEY
              ? 'Enter a location and click "Find on map" to preview the pin.'
              : "Map preview is currently unavailable."}
          </div>
        )}
        {locationDisplayText ? (
          <p className="create-wizard-location-preview-address">
            <span>Address</span>
            <strong className="create-wizard-address-block">{locationDisplayText}</strong>
          </p>
        ) : null}
      </div>
    </section>
  );

  const renderStepType = () => (
    <section className="host-access">
      <div role="radiogroup" aria-label="Who can join?">
        <div className="create-wizard-radio-list">
          {visibilityOptions.map((option) => (
            <div key={option.key} className={`host-access-choice ${visibilityType === option.key ? "is-selected" : ""}`}>
              <label>
                <input
                  type="radio"
                  name="tailgate-type"
                  aria-label={option.label}
                  aria-describedby={`access-description-${option.key}`}
                  checked={visibilityType === option.key}
                  onChange={() => handleVisibilitySelect(option.key)}
                />
                <span className="host-access-icon"><AccessIcon type={option.key} /></span>
                <span>
                  <strong id={`access-title-${option.key}`}>
                    {option.label}
                    {visibilityType === option.key && <span className="host-access-check" aria-hidden="true">✓</span>}
                  </strong>
                  <span id={`access-description-${option.key}`} className="create-wizard-radio-help">
                    {option.description}
                    {option.key === "open_paid" && (payoutAccountLoading || !payoutReady) && (
                      <span className="create-wizard-radio-warning">
                        {payoutAccountLoading ? "Checking payout setup…" : "Requires payout setup"}
                      </span>
                    )}
                  </span>
                </span>
              </label>
              <button type="button" aria-label="How it works" aria-describedby={`access-title-${option.key}`}
                title={`How ${option.label} works`} onClick={() => setTypeInfoVisible(option.key)}>
                <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                  <circle cx="12" cy="12" r="9" /><path d="M12 11v5m0-8v.1" />
                </svg>
              </button>
            </div>
          ))}
        </div>
        {errors.visibilityType ? (
          <p role="alert" className="create-wizard-error">{errors.visibilityType}</p>
        ) : null}
        {visibilityType === "open_paid" ? (
          <p className="create-wizard-connect-status">
            Payout status: {connectStatus.replace("_", " ")}
          </p>
        ) : null}
      </div>
      {visibilityType === "private" && (
        <p className="host-access-hint">Add guests in step {stepNumberFor("invite")}. Send invitations when you create the tailgate or save them for later.</p>
      )}
    </section>
  );

  const renderStepTickets = () => (
    <section className="create-wizard-stack">
      <div className="create-wizard-card">
        <div className="create-wizard-card-header">
          <h2>{`Step ${stepNumberFor("tickets")}: Tickets & Pricing`}</h2>
        </div>
        <div className="create-wizard-ticket-section">
          <div className="create-wizard-ticket-toolbar">
            <div>
              <h3>Ticket types</h3>
              <p>Build the lineup guests will choose from at checkout.</p>
            </div>
          </div>
          <p className="create-wizard-ticket-count">
            {ticketTypes.length} of {MAX_TICKET_TYPES} ticket types configured
          </p>
          {errors.ticketTypes ? <p role="alert" className="create-wizard-error">{errors.ticketTypes}</p> : null}
          <div className="create-wizard-ticket-list">
            {ticketTypes.map((ticketType, index) => (
              <div key={ticketType.id} className="create-wizard-ticket-card">
                <div className="create-wizard-ticket-card-header">
                  <div>
                    <h4>
                      {ticketType.name.trim() ? ticketType.name.trim() : `Ticket type ${index + 1}`}
                    </h4>
                    <p>Visible to guests during checkout.</p>
                  </div>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => removeTicketType(ticketType.id)}
                    disabled={ticketTypes.length <= 1}
                  >
                    Remove
                  </button>
                </div>
                <div>
                  <label className="input-label" htmlFor={`ticket-type-name-${ticketType.id}`}>
                    Ticket type name
                  </label>
                  <input
                    id={`ticket-type-name-${ticketType.id}`}
                    className="text-input create-wizard-input"
                    value={ticketType.name}
                    onChange={(event) => {
                      updateTicketType(ticketType.id, {
                        name: limitTicketTypeNameInput(event.target.value)
                      });
                      setErrors((prev) => ({
                        ...prev,
                        ticketTypes: "",
                        [`ticketTypeName_${ticketType.id}`]: ""
                      }));
                    }}
                    placeholder="VIP, Parking Pass, Kids Ticket..."
                  />
                  {errors[`ticketTypeName_${ticketType.id}`] ? (
                    <p role="alert" className="create-wizard-error">{errors[`ticketTypeName_${ticketType.id}`]}</p>
                  ) : null}
                </div>
                <div>
                  <label className="input-label" htmlFor={`ticket-type-description-${ticketType.id}`}>
                    Description (optional)
                  </label>
                  <textarea
                    id={`ticket-type-description-${ticketType.id}`}
                    className="text-input create-wizard-input create-wizard-textarea create-wizard-ticket-description"
                    value={ticketType.description || ""}
                    onChange={(event) =>
                      updateTicketType(ticketType.id, {
                        description: limitTicketTypeDescriptionInput(event.target.value)
                      })
                    }
                    placeholder="Tell guests what this ticket includes."
                  />
                </div>
                <div className="create-wizard-ticket-price-row">
                  <div>
                    <label className="input-label" htmlFor={`ticket-type-price-${ticketType.id}`}>
                      Price (USD)
                    </label>
                    <div className="create-wizard-input-with-prefix">
                      <span className="create-wizard-input-prefix" aria-hidden="true">$</span>
                      <input
                        id={`ticket-type-price-${ticketType.id}`}
                        className="text-input create-wizard-input"
                        value={formatPriceInput(ticketType.priceCents)}
                        onChange={(event) => {
                          const cleaned = event.target.value.replace(/[^0-9.]/g, "");
                          updateTicketType(ticketType.id, {
                            priceCents: parsePriceInputToCents(cleaned) ?? 0
                          });
                          setErrors((prev) => ({
                            ...prev,
                            ticketTypes: "",
                            [`ticketTypePrice_${ticketType.id}`]: ""
                          }));
                        }}
                        placeholder="25.00"
                        inputMode="decimal"
                      />
                    </div>
                    {errors[`ticketTypePrice_${ticketType.id}`] ? (
                      <p role="alert" className="create-wizard-error">
                        {errors[`ticketTypePrice_${ticketType.id}`]}
                      </p>
                    ) : null}
                  </div>
                  <div className="create-wizard-ticket-currency-pill">
                    <span>USD</span>
                  </div>
                </div>
                <div>
                  <label className="input-label" htmlFor={`ticket-type-capacity-${ticketType.id}`}>
                    Capacity for this ticket type
                  </label>
                  <input
                    id={`ticket-type-capacity-${ticketType.id}`}
                    className="text-input create-wizard-input"
                    value={
                      typeof ticketType.quantityAvailable === "number"
                        ? String(ticketType.quantityAvailable)
                        : ""
                    }
                    onChange={(event) => {
                      const cleaned = event.target.value.replace(/\D/g, "");
                      updateTicketType(ticketType.id, {
                        quantityAvailable: cleaned ? parseCapacityInput(cleaned) : null
                      });
                      setErrors((prev) => ({
                        ...prev,
                        [`ticketTypeCapacity_${ticketType.id}`]: ""
                      }));
                    }}
                    placeholder="50"
                    inputMode="numeric"
                  />
                  <p className="meta-muted">
                    This ticket type sells up to this many tickets.
                  </p>
                  {errors[`ticketTypeCapacity_${ticketType.id}`] ? (
                    <p role="alert" className="create-wizard-error">
                      {errors[`ticketTypeCapacity_${ticketType.id}`]}
                    </p>
                  ) : null}
                </div>
              </div>
            ))}
            <button
              type="button"
              className="create-wizard-ticket-add-card"
              onClick={addTicketType}
              disabled={ticketTypes.length >= MAX_TICKET_TYPES}
            >
              <strong>
                {ticketTypes.length >= MAX_TICKET_TYPES
                  ? "Ticket type limit reached"
                  : "Add another ticket type"}
              </strong>
              <span>
                {ticketTypes.length >= MAX_TICKET_TYPES
                  ? `You can add up to ${MAX_TICKET_TYPES} ticket types.`
                  : "Use this for VIP, parking, early entry, or any other tier you want to offer."}
              </span>
            </button>
          </div>
        </div>
      </div>

      <div className="create-wizard-card">
        <div className="create-wizard-card-header">
          <h2>Sales Settings</h2>
        </div>
        <div className="create-wizard-ticket-settings">
          <div>
            <label className="input-label" htmlFor="ticket-sales-cutoff-days">
              Stop selling tickets (days before)
            </label>
            <input
              id="ticket-sales-cutoff-days"
              className="text-input create-wizard-input"
              value={ticketSalesCutoffDaysInput}
              onChange={(event) => {
                setTicketSalesCutoffDaysInput(event.target.value.replace(/\D/g, ""));
                clearFieldError("ticketSalesCutoffDaysInput");
              }}
              placeholder="0"
              inputMode="numeric"
            />
            <p className="meta-muted">Set to 0 to allow sales until event start.</p>
            {errors.ticketSalesCutoffDaysInput || ticketSalesCutoffInvalid ? (
              <p role="alert" className="create-wizard-error">
                {errors.ticketSalesCutoffDaysInput ?? "Use a whole number from 0 to 365."}
              </p>
            ) : null}
          </div>
          <div>
            <label className="input-label" htmlFor="ticket-capacity">Calculated event capacity</label>
            <input
              id="ticket-capacity"
              className="text-input create-wizard-input"
              value={calculatedEventCapacity ? String(calculatedEventCapacity) : ""}
              placeholder="Add capacities above"
              readOnly
            />
            <p className="meta-muted">
              This total is calculated from the sum of all ticket type capacities.
            </p>
          </div>
        </div>
      </div>

      {renderPaidTicketSummaryCard()}
    </section>
  );

  function renderPaidTicketSummaryCard() {
    return (
      <div className="create-wizard-fee-card">
        <div className="create-wizard-fee-header">
          <div>
            <h3>Platform fee: {hostPlatformFeePercent}%</h3>
            <p>
              TailgateTime's fee includes transaction processing, payout handling, and payment
              support for each paid ticket.
            </p>
          </div>
          <button
            type="button"
            className="link-button create-wizard-fee-link"
            onClick={() => setPaidFeeModalOpen(true)}
          >
            Fee details
          </button>
        </div>
        {paidTicketEstimate ? (
          <>
            <div className="create-wizard-fee-tier-list">
              {paidTicketEstimate.perTicketType.map((ticketType) => (
                <div key={ticketType.id} className="create-wizard-fee-tier-row">
                  <div>
                    <strong>{ticketType.name}</strong>
                    <span>{formatUsdFromCents(ticketType.priceCents)} ticket</span>
                  </div>
                  <div>
                    <strong>{formatUsdFromCents(ticketType.totalFee)} fee</strong>
                    <span>Host gets {formatUsdFromCents(ticketType.payout)}</span>
                    {ticketType.selloutPayout !== null && ticketType.quantityAvailable !== null ? (
                      <span>
                        At {ticketType.quantityAvailable} sold: Host gets{" "}
                        {formatUsdFromCents(ticketType.selloutPayout)}
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <p className="create-wizard-fee-empty">
            Add at least one valid ticket type to preview the fee breakdown.
          </p>
        )}
      </div>
    );
  }

  const renderStepInvite = () => (
    <section className="create-wizard-stack">
      {guestInvitesEnabled ? (
        <div className="create-wizard-card">
          <div className="create-wizard-card-header">
            <h2>{`Step ${stepNumberFor("invite")}: Invite Friends`}</h2>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setContactModalOpen(true)}
            >
              Add Guests
            </button>
          </div>

          <label className="create-wizard-switch-row create-wizard-switch-row-block">
            <input type="checkbox" checked={sendInvitationsLater}
              onChange={(event) => setSendInvitationsLater(event.target.checked)} />
            <span>Send invitations later<small>Save your guest list now. Send invitations from the event’s Guest List when you’re ready.</small></span>
          </label>
          <div className="create-wizard-guest-plus-card">
            <label className="create-wizard-switch-row create-wizard-switch-row-block">
              <input
                type="checkbox"
                checked={allowGuestPlusOnInvite}
                onChange={(event) => {
                  setAllowGuestPlusOnInvite(event.target.checked);
                  clearFieldError("guestPlusLimit");
                }}
              />
              <span>
                <strong>Allow guests to bring guests</strong>
                <small>Let each invitee RSVP with additional people.</small>
              </span>
            </label>

            {allowGuestPlusOnInvite ? (
              <div className="create-wizard-guest-plus-limit">
                <label className="input-label" htmlFor="guest-plus-limit">
                  Max additional guests per invite
                </label>
                <input
                  id="guest-plus-limit"
                  className="text-input create-wizard-input"
                  inputMode="numeric"
                  value={maxAdditionalGuestsPerInvite}
                  onChange={(event) => {
                    setMaxAdditionalGuestsPerInvite(
                      event.target.value.replace(/[^0-9]/g, "").slice(0, 2)
                    );
                    clearFieldError("guestPlusLimit");
                  }}
                  placeholder="2"
                />
                {errors.guestPlusLimit ? (
                  <p role="alert" className="create-wizard-error">{errors.guestPlusLimit}</p>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="create-wizard-inline-grid">
            <div>
              <label className="input-label" htmlFor="manual-guest-name">Guest Name</label>
              <input
                id="manual-guest-name"
                className="text-input create-wizard-input"
                value={manualGuestName}
                onChange={(event) => {
                  setManualGuestName(event.target.value);
                  clearFieldError("manualGuestName");
                }}
                placeholder="Guest name"
              />
              {errors.manualGuestName ? (
                <p role="alert" className="create-wizard-error">{errors.manualGuestName}</p>
              ) : null}
            </div>
            <div>
              <label className="input-label" htmlFor="manual-guest-phone">Guest Phone</label>
              <input
                id="manual-guest-phone"
                type="tel"
                className="text-input create-wizard-input"
                value={manualGuestPhone}
                onChange={(event) => {
                  setManualGuestPhone(formatPhone(event.target.value));
                  clearFieldError("manualGuestPhone");
                }}
                placeholder="(555) 555-5555"
              />
              {errors.manualGuestPhone ? (
                <p role="alert" className="create-wizard-error">{errors.manualGuestPhone}</p>
              ) : null}
            </div>
          </div>

          <div className="create-wizard-inline-actions">
            <button type="button" className="primary-button" onClick={addManualGuest}>
              Add guest
            </button>
          </div>

          <div className="create-wizard-guest-list">
            {guests.length === 0 ? (
              <p className="meta-muted">No guests invited yet.</p>
            ) : (
              guests.map((guest) => (
                <div className="create-wizard-guest-row" key={guest.id}>
                  <div>
                    <p className="create-wizard-guest-name">{guest.name}</p>
                    <p className="create-wizard-guest-phone">{guest.phone}</p>
                  </div>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => removeGuest(guest.id)}
                  >
                    Remove
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      <div className="create-wizard-card">
        <div className="create-wizard-card-header">
          <h2>{guestInvitesEnabled ? "Optional Add-ons" : `Step ${stepNumberFor("invite")}: Optional Add-ons`}</h2>
        </div>
        <p className="section-subtitle">
          {guestInvitesEnabled
            ? "Add a timeline or a quiz for your guests. You can skip both."
            : "Add a timeline or go straight to review. Once you create your tailgate, share the public link with guests."}
        </p>
        <label className="create-wizard-switch-row">
          <input
            type="checkbox"
            checked={timelineEnabled}
            onChange={(event) => {
              const checked = event.target.checked;
              setTimelineEnabled(checked);
              if (!checked) {
                resetTimelineForm();
              }
            }}
          />
          <span>Include timeline</span>
        </label>
        {quizCreationAllowed ? (
          <label className="create-wizard-switch-row">
            <input
              type="checkbox"
              checked={quizEnabled}
              onChange={(event) => {
                const checked = event.target.checked;
                setQuizEnabled(checked);
                clearQuizValidation();
              }}
            />
            <span>Include quiz</span>
          </label>
        ) : null}
        {errors.quizEnabled ? <p role="alert" className="create-wizard-error">{errors.quizEnabled}</p> : null}
      </div>

      {timelineEnabled ? (
        <div className="create-wizard-card">
          <div className="create-wizard-card-header">
            <h2>Timeline</h2>
          </div>
          <p className="section-subtitle">
            Build a run-of-show for attendees. You can publish it later from event details.
          </p>
          <div className="create-wizard-inline-grid">
            <div>
              <label className="input-label" htmlFor="timeline-title">Step Title</label>
              <input
                id="timeline-title"
                className="text-input create-wizard-input"
                value={timelineTitle}
                onChange={(event) => {
                  setTimelineTitle(event.target.value);
                  clearFieldError("timelineTitle");
                }}
                placeholder="Grill setup"
              />
              {errors.timelineTitle ? (
                <p role="alert" className="create-wizard-error">{errors.timelineTitle}</p>
              ) : null}
            </div>
            <div>
              <label className="input-label" htmlFor="timeline-start-time">Start Time</label>
              <input
                id="timeline-start-time"
                className="text-input create-wizard-input"
                type="time"
                value={timelineStartTime}
                onChange={(event) => {
                  setTimelineStartTime(event.target.value);
                  clearFieldError("timelineStartTime");
                }}
              />
              {errors.timelineStartTime ? (
                <p role="alert" className="create-wizard-error">{errors.timelineStartTime}</p>
              ) : null}
            </div>
          </div>
          <label className="input-label" htmlFor="timeline-description">Description (optional)</label>
          <textarea
            id="timeline-description"
            className="text-input create-wizard-input create-wizard-textarea"
            value={timelineDescription}
            onChange={(event) => setTimelineDescription(event.target.value)}
            placeholder="Get coolers, chairs, and food stations ready."
          />
          <p className="input-label create-wizard-choice-label">Duration</p>
          <div className="create-wizard-timeline-duration-row">
            <div>
              <input
                className="text-input create-wizard-input"
                value={timelineDurationHours}
                onChange={(event) =>
                  setTimelineDurationHours(event.target.value.replace(/\D/g, ""))
                }
                placeholder="0"
              />
              <small>Hours</small>
            </div>
            <div>
              <input
                className="text-input create-wizard-input"
                value={timelineDurationMinutes}
                onChange={(event) =>
                  setTimelineDurationMinutes(event.target.value.replace(/\D/g, ""))
                }
                placeholder="30"
              />
              <small>Minutes</small>
            </div>
            <div>
              <input
                className="text-input create-wizard-input"
                value={timelineDurationSeconds}
                onChange={(event) =>
                  setTimelineDurationSeconds(event.target.value.replace(/\D/g, ""))
                }
                placeholder="0"
              />
              <small>Seconds</small>
            </div>
          </div>
          <div className="create-wizard-inline-actions create-wizard-timeline-actions">
            <button
              type="button"
              className="primary-button"
              onClick={handleSaveTimelineStep}
            >
              {editingTimelineId ? "Update step" : "Add step"}
            </button>
            {editingTimelineId ? (
              <button
                type="button"
                className="secondary-button"
                onClick={resetTimelineForm}
              >
                Cancel edit
              </button>
            ) : null}
          </div>
          <div className="create-wizard-timeline-list">
            {timelineSteps.length === 0 ? (
              <p className="meta-muted">No timeline steps yet.</p>
            ) : (
              timelineSteps.map((step) => {
                const baseDate = toStartDateTime(eventDate, eventTime);
                const window = baseDate
                  ? buildTimelineWindow(
                      baseDate,
                      step.startTime,
                      step.durationHours,
                      step.durationMinutes,
                      step.durationSeconds
                    )
                  : null;
                const timeUntilKickoff =
                  baseDate && window
                    ? formatDurationCountdown(baseDate.getTime() - window.end.getTime())
                    : "--:--:--";
                return (
                  <div className="create-wizard-timeline-row" key={step.id}>
                    <div>
                      <p className="create-wizard-guest-name">{step.title}</p>
                      {step.description ? (
                        <p className="create-wizard-timeline-description">{step.description}</p>
                      ) : null}
                      <p className="create-wizard-guest-phone">
                        {window
                          ? `${window.start.toLocaleTimeString([], { timeZone,
                              hour: "numeric",
                              minute: "2-digit"
                            })} - ${window.end.toLocaleTimeString([], { timeZone,
                              hour: "numeric",
                              minute: "2-digit"
                            })}`
                          : step.startTime}
                      </p>
                      <p className="create-wizard-timeline-countdown">
                        Time until kickoff: {timeUntilKickoff}
                      </p>
                    </div>
                    <div className="create-wizard-timeline-row-actions">
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => editTimelineStep(step)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => removeTimelineStep(step.id)}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : null}

      {quizEnabled ? (
        <div className="create-wizard-card">
          <div className="create-wizard-card-header">
            <h2>
              Create Quiz - Question {currentQuizQuestionIndex + 1} / {quizQuestions.length}
            </h2>
          </div>
          <p className="section-subtitle">
            Match the mobile flow: title your quiz, then build up to 10 questions.
          </p>

          <label className="input-label" htmlFor="quiz-title">Quiz Name</label>
          <input
            id="quiz-title"
            className="text-input create-wizard-input"
            value={quizTitle}
            onChange={(event) => {
              setQuizTitle(event.target.value);
              if (quizTitleError && event.target.value.trim()) {
                setQuizTitleError("");
              }
              setQuizValidationMessage(null);
            }}
            placeholder="Ex: Steelers Pregame Trivia"
          />
          {quizTitleError ? <p role="alert" className="create-wizard-error">{quizTitleError}</p> : null}
          {quizValidationMessage ? (
            <p role="alert" className="create-wizard-error">{quizValidationMessage}</p>
          ) : null}

          <div className="create-wizard-quiz-chip-row">
            {quizQuestions.map((question, index) => {
              const active = currentQuizQuestionIndex === index;
              const hasError = Boolean(quizErrors[index]);
              const complete = isQuizQuestionComplete(question);
              return (
                <button
                  key={question.id}
                  type="button"
                  className={`create-wizard-quiz-chip ${active ? "active" : ""} ${hasError ? "error" : ""}`}
                  onClick={() => setCurrentQuizQuestionIndex(index)}
                >
                  <span>Q{index + 1}</span>
                  {hasError ? <span className="create-wizard-quiz-chip-status">!</span> : null}
                  {!hasError && complete ? (
                    <span className="create-wizard-quiz-chip-status">✓</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="create-wizard-inline-actions create-wizard-quiz-actions">
            {quizQuestions.length > 1 ? (
              <button
                type="button"
                className="secondary-button"
                onClick={handleDeleteCurrentQuizQuestion}
              >
                Delete question
              </button>
            ) : null}
            <button
              type="button"
              className="secondary-button"
              disabled={quizQuestions.length >= MAX_QUIZ_QUESTIONS}
              onClick={handleAddQuizQuestion}
            >
              Add question
            </button>
          </div>

          <div className="create-wizard-quiz-type-toggle">
            <button
              type="button"
              className={`secondary-button ${currentQuizQuestion.type === "multiple" ? "active" : ""}`}
              onClick={() => setQuizQuestionType("multiple")}
            >
              Multiple Choice
            </button>
            <button
              type="button"
              className={`secondary-button ${currentQuizQuestion.type === "truefalse" ? "active" : ""}`}
              onClick={() => setQuizQuestionType("truefalse")}
            >
              True / False
            </button>
          </div>

          <label className="input-label" htmlFor="quiz-question-text">Question Text</label>
          <textarea
            id="quiz-question-text"
            className="text-input create-wizard-input create-wizard-textarea"
            value={currentQuizQuestion.questionText}
            onChange={(event) => updateQuizQuestionText(event.target.value)}
            placeholder="Ask something fun..."
          />
          {currentQuizErrors.questionText ? (
            <p role="alert" className="create-wizard-error">{currentQuizErrors.questionText}</p>
          ) : null}

          <p className="input-label create-wizard-choice-label">Choices</p>
          <div className="create-wizard-choice-grid">
            {currentQuizQuestion.choices.map((choice) => (
              <div key={choice.id} className="create-wizard-choice-row create-wizard-quiz-choice-row">
                <button
                  type="button"
                  className={`create-wizard-choice-radio ${currentQuizQuestion.correctChoiceId === choice.id ? "active" : ""}`}
                  onClick={() => setQuizCorrectChoice(choice.id)}
                >
                  {currentQuizQuestion.type === "truefalse"
                    ? choice.text.charAt(0).toUpperCase()
                    : choice.id.toUpperCase()}
                </button>
                <input
                  className="text-input create-wizard-input"
                  value={choice.text}
                  onChange={(event) => {
                    updateQuizChoiceText(choice.id, event.target.value);
                  }}
                  placeholder={`Choice ${choice.id.toUpperCase()}`}
                  disabled={currentQuizQuestion.type === "truefalse"}
                />
              </div>
            ))}
          </div>
          {currentQuizErrors.correctChoiceId ? (
            <p role="alert" className="create-wizard-error">{currentQuizErrors.correctChoiceId}</p>
          ) : null}
          {currentQuizErrors.choices
            ? Object.entries(currentQuizErrors.choices).map(([choiceId, message]) => (
                <p key={`${choiceId}-${message}`} className="create-wizard-error">
                  {message}
                </p>
              ))
            : null}

          <div className="create-wizard-quiz-preview">
            <p className="input-label">Preview</p>
            <p className="create-wizard-quiz-preview-question">
              {currentQuizQuestion.questionText.trim()
                ? currentQuizQuestion.questionText
                : "Start typing your question to see the preview."}
            </p>
            <div className="create-wizard-quiz-preview-choices">
              {currentQuizQuestion.choices.map((choice) => (
                <div
                  key={`preview-${choice.id}`}
                  className={`create-wizard-quiz-preview-choice ${
                    currentQuizQuestion.correctChoiceId === choice.id ? "correct" : ""
                  }`}
                >
                  {choice.text || "Choice text"}
                </div>
              ))}
            </div>
          </div>

          <div className="create-wizard-inline-actions create-wizard-review-jump">
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                if (!validateStep("invite")) return;
                setStepIndex(activeWizardSteps.findIndex((step) => step.key === "review"));
              }}
            >
              Review and Save
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );

  const renderStepReview = () => {
    const start = toStartDateTime(eventDate, eventTime);
    const end = toEndDateTime(eventDate, eventTime, eventEndTime);
    const invitedGuestNames = guests.map((guest, index) => {
      const trimmedName = guest.name.trim();
      return trimmedName.length > 0 ? trimmedName : `Guest ${index + 1}`;
    });
    const formattedStart = start
      ? start.toLocaleString([], { dateStyle: "short", timeStyle: "short", timeZone })
      : "Not set";
    const formattedEnd = end
      ? end.toLocaleString([], { dateStyle: "short", timeStyle: "short", timeZone })
      : "Not set";
    const enabledExpectations = expectationOptions
      .filter((option) => expectations[option.key])
      .map((option) => option.label);
    const parsedGuestPlusLimit = parseGuestPlusLimitInput(maxAdditionalGuestsPerInvite) ?? 1;
    const guestPlusSummary =
      visibilityType === "private"
        ? allowGuestPlusOnInvite
          ? `Enabled | Up to ${parsedGuestPlusLimit} additional guest${
              parsedGuestPlusLimit === 1 ? "" : "s"
            } per invite`
          : "Disabled"
        : "Not applicable";

    return (
      <section className="create-wizard-stack">
        <div className="create-wizard-card">
          <div className="create-wizard-card-header">
            <h2>{`Step ${stepNumberFor("review")}: Review and Create`}</h2>
          </div>

          <div className="create-wizard-review-edits" aria-label="Edit event sections">
            {activeWizardSteps.filter((step) => step.key !== "review").map((step, index) => (
              <button key={step.key} type="button" className="secondary-button" disabled={saving}
                onClick={() => setStepIndex(index)}>Edit {stepLabel(step).toLowerCase()}</button>
            ))}
          </div>
          <dl className="create-wizard-review-grid">
            <div>
              <dt>Event Name</dt>
              <dd>{eventName || "Not set"}</dd>
            </div>
            <div>
              <dt>Description</dt>
              <dd>{eventDescription || "Not set"}</dd>
            </div>
            {publicTeam && <div><dt>Team or matchup</dt><dd>{publicTeam}</dd></div>}
            {publicStadium && <div><dt>Stadium</dt><dd>{publicStadium}</dd></div>}
            <div>
              <dt>Start</dt>
              <dd>{formattedStart}</dd>
            </div>
            <div>
              <dt>End</dt>
              <dd>{formattedEnd}</dd>
            </div>
            <div>
              <dt>Location</dt>
              <dd className="create-wizard-address-block">{locationDisplayText || "Not set"}</dd>
            </div>
            <div>
              <dt>Timezone</dt>
              <dd>{timeZoneLabel(timeZone)} ({timeZone})</dd>
            </div>
            <div>
              <dt>Tailgate Type</dt>
              <dd>{selectedVisibility?.label ?? "Invite Only"}</dd>
            </div>
            {guestInvitesEnabled ? (
              <div>
                <dt>{sendInvitationsLater ? "Saved guests — invitations not sent" : "Invited Guests"}</dt>
                <dd>
                  {guests.length > 0 ? (
                    <details className="host-invitees">
                      <summary>{guests.length} {guests.length === 1 ? "guest" : "guests"}</summary>
                      <ul>
                        {invitedGuestNames.map((name, index) => (
                          <li key={`${name}-${index}`}>{name}</li>
                        ))}
                      </ul>
                    </details>
                  ) : (
                    "0"
                  )}
                </dd>
              </div>
            ) : null}
            {guestInvitesEnabled ? (
              <div>
                <dt>Guest Plus</dt>
                <dd>{guestPlusSummary}</dd>
              </div>
            ) : null}
            <div>
              <dt>Expectations</dt>
              <dd>
                {enabledExpectations.length > 0 ? enabledExpectations.join(", ") : "None selected"}
              </dd>
            </div>
            {quizCreationAllowed ? (
              <div>
                <dt>Quiz</dt>
                <dd>
                  {quizEnabled
                    ? quizTitle.trim()
                      ? `${quizTitle.trim()} (${filledQuizQuestions.length} questions)`
                      : `${filledQuizQuestions.length} questions`
                    : "Not added"}
                </dd>
              </div>
            ) : null}
            <div>
              <dt>Timeline Steps</dt>
              <dd>{timelineEnabled ? timelineSteps.length : "Not added"}</dd>
            </div>
            <div>
              <dt>Cover Photos</dt>
              <dd>
                {coverImageDrafts.length > 0
                  ? `${coverImageDrafts.length} selected`
                  : "None selected"}
              </dd>
            </div>
          </dl>
        </div>

        {visibilityType === "open_paid" ? renderPaidTicketSummaryCard() : null}

        <div className="create-wizard-card create-wizard-map-card">
          <div className="create-wizard-card-header">
            <h2>Map Preview</h2>
          </div>
          {mapUrl ? (
            <iframe
              title="Tailgate location review map"
              className="create-wizard-map-iframe"
              src={mapUrl}
            />
          ) : (
            <div className="create-wizard-map-placeholder">No map preview available yet.</div>
          )}
          {locationDisplayText ? (
            <p className="create-wizard-location-preview-address">
              <span>Using address</span>
              <strong className="create-wizard-address-block">{locationDisplayText}</strong>
            </p>
          ) : null}
        </div>
      </section>
    );
  };

  if (user?.uid && payoutAccountLoading) {
    return (
      <AppShell
        showHeaderActions={false}
        header={
          <div className="create-wizard-shell-header">
            <h1>Create Tailgate Event</h1>
          </div>
        }
      >
        <section className="page-loading-state" aria-live="polite" aria-busy="true">
          <div className="page-loading-spinner" aria-hidden="true" />
          <p>Loading Stripe account...</p>
        </section>
      </AppShell>
    );
  }

  return (
    <AppShell
      showHeaderActions={false}
      header={
        <div className="create-wizard-shell-header">
          <h1>Create Tailgate Event</h1>
        </div>
      }
    >
      <section className="create-wizard-page create-wizard-modern">
        <div className="create-wizard-progress-shell">
          <strong>{progressLabel}</strong>
          <div className="create-wizard-progress-bars" role="progressbar" aria-label="Tailgate creation progress" aria-valuemin={1} aria-valuemax={activeWizardSteps.length} aria-valuenow={stepIndex + 1}>
            {activeWizardSteps.map((step, index) => (
              <div
                key={step.key}
                className={`create-wizard-progress-segment ${index <= stepIndex ? "active" : ""}`}
              />
            ))}
          </div>
          <span>{stepSubtitle}</span>
        </div>

        <nav className="create-wizard-step-nav" aria-label="Creation steps">
          {activeWizardSteps.map((step, index) => (
            <button key={step.key} type="button" aria-current={index === stepIndex ? "step" : undefined}
              disabled={index > stepIndex || saving || advancing}
              onClick={() => setStepIndex(index)}>
              <span aria-hidden="true">{index < stepIndex ? "✓" : index + 1}</span>
              <b>{stepLabel(step)}</b>
            </button>
          ))}
        </nav>
        <div className="create-wizard-workspace">
        <div className="create-wizard-main">
        <h2 ref={stepHeadingRef} tabIndex={-1} className={currentStepKey === "type" ? "host-access-question" : "host-visually-hidden"}>
          {currentStepKey === "type" ? "Who can join?" : `${progressLabel}. ${stepSubtitle}`}
        </h2>
        <div className="create-wizard-body" aria-busy={advancing || saving}>
          {currentStepKey === "type" ? renderStepType() : null}
          {currentStepKey === "tickets" ? renderStepTickets() : null}
          {currentStepKey === "details" ? renderStepDetails() : null}
          {currentStepKey === "location" ? renderStepLocation() : null}
          {currentStepKey === "invite" ? renderStepInvite() : null}
          {currentStepKey === "review" ? renderStepReview() : null}
        </div>

        {errors.submit ? <p className="create-wizard-error global">{errors.submit}</p> : null}
        {successMessage ? <p className="create-wizard-success">{successMessage}</p> : null}

        <div className="create-wizard-footer">
          {stepIndex > 0 && (
            <button type="button" className="secondary-button" disabled={saving || advancing} onClick={handleBack}>
              Back
            </button>
          )}
          {stepIndex < activeWizardSteps.length - 1 ? (
            <button type="button" className="primary-button" disabled={advancing || (currentStepKey === "location" && eventZone.loading)} onClick={() => void handleNext()}>
              {advancing ? "Checking location…" : currentStepKey === "type"
                ? visibilityType === "open_paid"
                  ? "Next: Tickets & Pricing"
                  : "Next: Event Details"
                : currentStepKey === "tickets"
                ? "Next: Event Details"
                : currentStepKey === "details"
                ? "Next: Event Location"
                : currentStepKey === "location"
                ? guestInvitesEnabled
                  ? "Next: Invite + Add-ons"
                  : "Next: Optional Add-ons"
                : "Next: Review and Create"}
            </button>
          ) : (
            <button
              type="button"
              className="primary-button"
              disabled={saving}
              onClick={() => void handleCreateTailgate()}
            >
              {saving ? "Creating..." : "Create"}
            </button>
          )}
        </div>
        </div>
        <aside className="create-wizard-preview" aria-label="Live event summary">
          <div className="create-wizard-preview-cover">
            <img src={coverImageDrafts[0]?.previewUrl || "/images/lot-at-sunset.jpg"} alt={coverImageDrafts[0] ? "Your tailgate cover preview" : ""} />
          </div>
          <div className="create-wizard-preview-content">
            <span className="create-wizard-preview-badge">{selectedVisibility?.label}</span>
            <h3>{eventName.trim() || "Your tailgate"}</h3>
            <dl>
              <div><dt>When</dt><dd>{eventDate ? toStartDateTime(eventDate, eventTime || "12:00")?.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric", timeZone }) : "Date to be decided"}{eventTime ? ` · ${eventTime}` : ""}<br />{timeZoneLabel(timeZone)}</dd></div>
              <div><dt>Where</dt><dd>{locationSummary || "Location to be decided"}</dd></div>
              <div><dt>{visibilityType === "open_paid" ? "Tickets" : "Entry"}</dt><dd>{visibilityType === "open_paid" ? `${ticketTypes.length} ticket type${ticketTypes.length === 1 ? "" : "s"}` : visibilityType === "private" ? "By invitation" : "Free to join"}</dd></div>
            </dl>
            <p className="create-wizard-preview-note">Review your details before you select Create.</p>
          </div>
        </aside>
        </div>
      </section>

      {contactModalOpen && guestInvitesEnabled ? (
        <WizardDialog onDismiss={() => setContactModalOpen(false)}>
          <div className="create-wizard-modal">
            <div className="create-wizard-modal-header">
              <h3 id="host-dialog-title">Add Guests</h3>
              <button
                type="button"
                className="link-button"
                onClick={() => setContactModalOpen(false)}
              >
                Close
              </button>
            </div>
            <input
              className="text-input create-wizard-input"
              placeholder="Search contacts"
              aria-label="Search contacts"
              value={contactSearch}
              onChange={(event) => setContactSearch(event.target.value)}
            />
            <div className="create-wizard-contact-list">
              {filteredContacts.map((contact) => {
                const selected = selectedContactIds.includes(contact.id);
                return (
                  <button
                    key={contact.id}
                    type="button"
                    className={`create-wizard-contact-row ${selected ? "selected" : ""}`}
                    aria-pressed={selected}
                    onClick={() => toggleContactSelection(contact.id)}
                  >
                    <div>
                      <p>{contact.name}</p>
                      <span>{contact.phone}</span>
                    </div>
                    <span className="create-wizard-contact-check">{selected ? "✓" : ""}</span>
                  </button>
                );
              })}
            </div>
            <button type="button" className="primary-button" onClick={applySelectedContacts}>
              Add selected guests
            </button>
          </div>
        </WizardDialog>
      ) : null}

      {typeInfoVisible ? (
        <WizardDialog onDismiss={() => setTypeInfoVisible(null)}>
          <div className="create-wizard-modal create-wizard-payout-modal">
            <div className="create-wizard-modal-header">
              <h3 id="host-dialog-title">{visibilityHowItWorks[typeInfoVisible].title}</h3>
              <button
                type="button"
                className="link-button"
                onClick={() => setTypeInfoVisible(null)}
              >
                Close
              </button>
            </div>
            <p className="create-wizard-payout-copy">How it works</p>
            <ul className="create-wizard-type-info-list">
              {visibilityHowItWorks[typeInfoVisible].bullets.map((bullet) => (
                <li key={bullet}>{bullet}</li>
              ))}
            </ul>

          </div>
        </WizardDialog>
      ) : null}

      {paidFeeModalOpen ? (
        <WizardDialog onDismiss={() => setPaidFeeModalOpen(false)}>
          <div className="create-wizard-modal create-wizard-payout-modal">
            <div className="create-wizard-modal-header">
              <h3 id="host-dialog-title">Paid tailgates include a platform fee</h3>
              <button
                type="button"
                className="link-button"
                onClick={() => setPaidFeeModalOpen(false)}
              >
                Close
              </button>
            </div>
            {hostPlatformFeePercent < STANDARD_PLATFORM_FEE_PERCENT ? (
              <>
                <div className="create-wizard-promo-celebration-card">
                  <p className="create-wizard-promo-celebration-eyebrow">
                    Early adopter unlocked
                  </p>
                  <h4 className="create-wizard-promo-celebration-title">
                    Thanks for building TailgateTime with us.
                  </h4>
                  <p className="create-wizard-promo-celebration-body">
                    Your paid-event fee is currently {hostPlatformFeePercent}%.
                  </p>
                  {hostPromoEndsLabel ? (
                    <p className="create-wizard-promo-celebration-meta">
                      Locked in through {hostPromoEndsLabel}.
                    </p>
                  ) : null}
                </div>
                <p className="create-wizard-payout-copy">
                  You are currently on the early-adopter rate for paid events.
                </p>
                <p className="create-wizard-payout-status">
                  Standard host fee is {STANDARD_PLATFORM_FEE_PERCENT}%.
                </p>
              </>
            ) : (
              <>
                <p className="create-wizard-payout-copy">
                  TailgateTime charges a {STANDARD_PLATFORM_FEE_PERCENT}% platform fee on ticket
                  sales for paid events.
                </p>
                <p className="create-wizard-payout-status">
                  Your current fee for paid tailgates is {hostPlatformFeePercent}%.
                </p>
              </>
            )}
            <p className="create-wizard-payout-copy">
              The fee includes transaction processing, payouts and payment support.
            </p>
            <p className="create-wizard-payout-copy">
              Hosts who sold at least {EARLY_ADOPTER_MIN_TICKETS_SOLD} tickets for a qualifying
              event before {PROMO_CUTOFF_DISPLAY} earned the {EARLY_ADOPTER_PLATFORM_FEE_PERCENT}%
              early adopter rate immediately. It lasts until one year after that event.
            </p>
            {paidTicketEstimate ? (
              <>
                <div className="create-wizard-fee-tier-list">
                  {paidTicketEstimate.perTicketType.map((ticketType) => (
                    <div key={ticketType.id} className="create-wizard-fee-tier-row">
                      <div>
                        <strong>{ticketType.name}</strong>
                        <span>{formatUsdFromCents(ticketType.priceCents)} ticket</span>
                      </div>
                      <div>
                        <strong>{formatUsdFromCents(ticketType.totalFee)} fee</strong>
                        <span>Host gets {formatUsdFromCents(ticketType.payout)}</span>
                        {ticketType.selloutPayout !== null &&
                        ticketType.quantityAvailable !== null ? (
                          <span>
                            At {ticketType.quantityAvailable} sold: Host gets{" "}
                            {formatUsdFromCents(ticketType.selloutPayout)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <p className="create-wizard-fee-empty">
                Add a valid ticket type after continuing to preview the full fee breakdown.
              </p>
            )}
            <div className="create-wizard-payout-actions">
              <button type="button" className="primary-button" onClick={acknowledgePaidFee}>
                I understand, continue
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => setPaidFeeModalOpen(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </WizardDialog>
      ) : null}

      {payoutModalOpen ? (
        <WizardDialog onDismiss={() => !payoutSetupLoading && setPayoutModalOpen(false)}>
          <div className="create-wizard-modal create-wizard-payout-modal">
            <div className="create-wizard-modal-header">
              <h3 id="host-dialog-title">Set up payouts for paid tailgates</h3>
              <button
                type="button"
                className="link-button"
                onClick={() => setPayoutModalOpen(false)}
                disabled={payoutSetupLoading}
              >
                Close
              </button>
            </div>
            <p className="create-wizard-payout-copy">
              Finish payout setup so you can charge for entry and receive payouts.
            </p>
            <p className="create-wizard-payout-status">
              Current status: {connectStatus.replace("_", " ")}
            </p>
            {payoutSetupError ? (
              <p className="create-wizard-error global">{payoutSetupError}</p>
            ) : null}
            <div className="create-wizard-payout-actions">
              <button
                type="button"
                className="primary-button"
                onClick={() => void handlePayoutSetup()}
                disabled={payoutSetupLoading}
              >
                {payoutSetupLoading ? "Opening payout setup..." : "Set up payouts"}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => setPayoutModalOpen(false)}
                disabled={payoutSetupLoading}
              >
                Cancel
              </button>
            </div>
          </div>
        </WizardDialog>
      ) : null}
    </AppShell>
  );
}
