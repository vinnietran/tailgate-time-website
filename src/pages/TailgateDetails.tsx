import { checkoutReturnUrls } from "../utils/checkout";
import { scheduleTargetUpdate, scheduleTimeRemaining } from "../utils/schedule";
import { copyInviteDrafts } from "../utils/inviteDrafts";
import { dateTimeInputs, eventDateTime, eventTimelineWindow, deviceTimeZone, timeZoneLabel, TIME_ZONE_DATE_ERROR, validTimeZone } from "../utils/eventTimeZone";
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  addDoc,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
  where
} from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";
import { getBlob, getDownloadURL, ref } from "firebase/storage";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import AppShell from "../components/AppShell";
import {
  IconCalendar,
  IconCheckin,
  IconCopy,
  IconDashboard,
  IconLocation,
  IconMessage,
  IconSpark,
  IconUser
} from "../components/Icons";
import { PublicTopNav } from "../components/PublicTopNav";
import { formatPriceInput } from "../features/create-event/ticketing";
import {
  MAX_TICKET_TYPES,
  hasRequiredTicketTypes,
  getActiveEventTicketTypes,
  limitTicketTypeDescriptionInput,
  limitTicketTypeNameInput,
  resolveLowestTicketTypePriceCents,
  summarizeTicketPricing,
  sanitizeTicketTypeDescription,
  sanitizeTicketTypeName,
  type EventTicketType
} from "../features/ticketing/ticketTypes";
import { useAuth } from "../hooks/useAuth";
import { useDialog } from "../hooks/useDialog";
import {
  app as firebaseApp,
  db,
  functions as firebaseFunctions,
  getAppCheckTokenValue,
  storage as firebaseStorage
} from "../lib/firebase";
import { mockTailgates } from "../data/mockTailgates";
import { TailgateEvent, TailgateStatus, VisibilityType } from "../types";
import {
  buildEventSizeSummary,
  formatTicketPricingLabel,
  estimateHostPayout,
  getOpenEventSizeLabel,
  getTailgateCrowdTag,
  getVisibilityLabel
} from "../utils/tailgate";
import {
  formatCurrencyFromCents,
  formatDateTimeRange,
  formatTimeRange
} from "../utils/format";
import {
  consumeClientRateLimit,
  formatRateLimitRetryAfter,
  resetClientRateLimit
} from "../utils/abuseGuard";
import { resolveLocationLabel } from "../utils/location";
import {
  capturePaidTailgateAttribution,
  trackPaidTailgateEvent
} from "../lib/paidTailgateAnalytics";

const MAPS_API_KEY = (
  import.meta.env.MAPS_API_KEY ??
  import.meta.env.VITE_MAPS_API_KEY ??
  ""
).trim();
const firebaseProjectId =
  (
    typeof import.meta.env.VITE_FIREBASE_PROJECT_ID === "string"
      ? import.meta.env.VITE_FIREBASE_PROJECT_ID
      : ""
  ).trim() ||
  ((firebaseApp?.options.projectId as string | undefined) ?? "").trim();
const submitInviteRsvpPublicUrl = firebaseProjectId && import.meta.env.VITE_E2E_MOCK_FIREBASE !== "true"
  ? `https://us-central1-${firebaseProjectId}.cloudfunctions.net/submitInviteRsvpPublic`
  : "";
const PUBLIC_RSVP_RATE_LIMIT_OPTIONS = {
  maxAttempts: 5,
  windowMs: 5 * 60 * 1000,
  blockMs: 15 * 60 * 1000
} as const;
const MAX_HOST_BROADCAST_MESSAGE_LENGTH = 320;
const MAX_CONTACT_HOST_MESSAGE_LENGTH = 1200;
const DAY_IN_MS = 24 * 60 * 60 * 1000;
const MAX_QUIZ_QUESTIONS = 10;
const DEFAULT_PLUS_LIMIT = 12;
const MAX_OPEN_FREE_PARTY_SIZE = 25;
const EMPTY_QUIZ_QUESTION_FALLBACK: QuizQuestion = {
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

type AttendeeFilterKey = "All" | "Going" | "Pending" | "Not Going";
type AttendeeStatus = "Host" | "Attending" | "Pending" | "Not Attending";
type TicketCheckState = "loading" | "confirmed" | "missing";
type GuestRsvpChoice = "Attending" | "Not Attending";
type InviteRsvpResponse = "yes" | "no";
type PlusGuestDraft = {
  id: string;
  attendeeId?: string;
  name: string;
  phone: string;
};
type InviteRsvpPayload = {
  eventId: string;
  guestId?: string;
  token?: string;
  rsvpStatus: InviteRsvpResponse;
  anonymousGuestCount: number;
  additionalGuests: Array<{
    attendeeId?: string;
    name: string;
    phone: string;
  }>;
};
type TimelineStep = {
  id: string;
  title: string;
  description?: string;
  timestampStart: Date;
  timestampEnd?: Date | null;
};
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
type ExpectationKey =
  | "foodProvided"
  | "alcoholProvided"
  | "byobWelcome"
  | "familyFriendly"
  | "musicLoud"
  | "grillAvailable"
  | "restroomNearby"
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

type AttendeeRecord = {
  id: string;
  token?: string;
  userId?: string;
  name: string;
  status: AttendeeStatus;
  phone?: string;
  email?: string;
  plusGuestsAnonymousCount?: number | string;
  additionalGuestCount?: number | string;
  plusGuestsNoContactCount?: number | string;
  isAdditionalGuestInvite?: boolean;
  invitedByGuestId?: string;
};

type LocationPin = {
  lat?: number;
  lng?: number;
};

type TimelineDraft = {
  title: string;
  description: string;
  startTime: string;
  durationHours: string;
  durationMinutes: string;
  durationSeconds: string;
};

type InlineEditDraft = {
  eventName: string;
  description: string;
  eventDate: string;
  eventStartTime: string;
  eventEndDate: string;
  eventEndTime: string;
  locationSummary: string;
  ticketPrice: string;
  capacity: string;
};

type InlineEditTicketTypeDraft = {
  id: string;
  name: string;
  description: string;
  price: string;
  quantityAvailable: string;
  currency: string;
  createdAt: unknown;
  updatedAt: unknown;
  isRemoved: boolean;
  wasExisting: boolean;
};

type GuestInviteDraft = {
  name: string;
  phone: string;
  email: string;
};

type HostBroadcastFeedbackTone = "success" | "info" | "error";

type HostBroadcastFeedback = {
  tone: HostBroadcastFeedbackTone;
  text: string;
};

type CoHostInviteRecord = {
  phoneNumberCanonical: string;
  phoneNumberDisplay?: string;
  invitedAt?: Date | null;
  invitedByUserId?: string | null;
};

type CoHostProfile = {
  userId: string;
  displayName: string;
  phone?: string | null;
};

type CheckoutPurchaseStatus =
  | "checkout_created"
  | "confirmed"
  | "expired"
  | "failed"
  | "refunded"
  | "cancelled"
  | null;

type HostTextToAttendeesInput = {
  eventId: string;
  message: string;
};

type HostTextToAttendeesResponse = {
  attemptedCount?: unknown;
  sentCount?: unknown;
  failedCount?: unknown;
  successfulPhones?: unknown;
};

type TicketTypeSelectOption = {
  id: string;
  name: string;
  description?: string;
  priceLabel: string;
  availabilityLabel?: string | null;
  disabled?: boolean;
};

type ContactEventHostInput = {
  eventId: string;
  message: string;
};

type ContactEventHostResponse = {
  success?: boolean;
  hostName?: string;
  cooldownMs?: number;
};

type TailgateDetail = {
  id: string;
  eventName: string;
  description?: string;
  coverImageUrls: string[];
  hostId: string;
  hostName: string;
  coHostIds: string[];
  coHostInvites: CoHostInviteRecord[];
  timeZone?: string;
  startDateTime: Date | null;
  endDateTime?: Date | null;
  locationRaw: unknown;
  locationSummary?: string;
  locationCoords?: { lat: number; lng: number } | null;
  attendees: AttendeeRecord[];
  draftInvitees?: AttendeeRecord[];
  inviteDeliveryMode?: string;
  visibilityType: VisibilityType;
  allowGuestPlusOnInvite?: boolean;
  maxAdditionalGuestsPerInvite?: number;
  capacity?: number;
  ticketPriceCents?: number;
  ticketTypes: EventTicketType[];
  ticketSalesCloseAt?: Date | null;
  currency: string;
  ticketTypeConfirmedSoldCount: Record<string, number>;
  ticketsSold?: number;
  grossRevenueCents?: number;
  platformFeeRevenueCents?: number;
  purchaseCount?: number;
  checkedInCount?: number;
  status?: string;
  cancelledAt?: Date | null;
  eventTargetTime?: Date | null;
  timelineEnabled?: boolean;
  schedulePublished?: boolean;
  quiz?: {
    title: string;
    questions: QuizQuestion[];
  } | null;
  expectations?: Partial<Record<ExpectationKey, boolean>>;
};

const expectationChipMap: Record<ExpectationKey, string> = {
  foodProvided: "Food",
  alcoholProvided: "Alcohol",
  byobWelcome: "BYOB",
  familyFriendly: "Family-friendly",
  musicLoud: "Loud music",
  grillAvailable: "Grill",
  restroomNearby: "Restroom nearby",
  musicLiveDj: "Live DJ",
  musicGameDayPlaylist: "Game-day playlist",
  musicBandSet: "Live band",
  musicCountryHits: "Country hits",
  musicHipHopHits: "Hip-hop / throwbacks",
  musicNoPreference: "Low-key audio",
  drinkByob: "BYOB welcome",
  drinkWaterSoda: "Water + soft drinks",
  drinkBeerSelection: "Beer lineup",
  drinkCraftCocktails: "Cocktails",
  drinkPremiumSpirits: "Premium spirits",
  drinkDryFriendly: "Dry-friendly",
  amenityLawnGames: "Lawn games",
  amenityTvWall: "TV / screen",
  amenityShadedSetup: "Shade tents",
  amenityPowerAccess: "Power access",
  amenityFamilyZone: "Family zone",
  amenityClimateControl: "Fans / heaters"
};

const attendeeStatusMeta: Record<AttendeeStatus, { label: string; className: string }> = {
  Host: { label: "Host", className: "event-attendee-host" },
  Attending: { label: "Going", className: "event-attendee-going" },
  Pending: { label: "Pending", className: "event-attendee-pending" },
  "Not Attending": { label: "Not Going", className: "event-attendee-not-going" }
};

const normalizedStatusMap: Record<string, AttendeeStatus> = {
  attending: "Attending",
  going: "Attending",
  host: "Host",
  hosted: "Host",
  pending: "Pending",
  invited: "Pending",
  undecided: "Pending",
  "not attending": "Not Attending",
  "not going": "Not Attending",
  declined: "Not Attending"
};
const coordinateRegex = /^-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?$/;
const MIN_INLINE_TICKET_PRICE_CENTS = 2000;

function normalizeTicketLifecycleStatus(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function isConfirmedPaidTicketStatus(status: string): boolean {
  return status === "valid" || status === "checked_in" || status === "confirmed";
}

function resolveTicketTypeIdFromRecord(data: Record<string, unknown>): string | null {
  const qrPayload =
    typeof data.qrPayload === "string" && data.qrPayload.trim().length > 0
      ? (() => {
          try {
            const parsed = JSON.parse(data.qrPayload) as Record<string, unknown>;
            return parsed && typeof parsed === "object" ? parsed : null;
          } catch {
            return null;
          }
        })()
      : null;
  return (
    firstString(
      data.ticketTypeId,
      data.ticket_type_id,
      data.typeId,
      asRecord(data.ticketType)?.id,
      asRecord(data.ticketType)?.ticketTypeId,
      asRecord(data.ticket)?.ticketTypeId,
      asRecord(data.purchase)?.ticketTypeId,
      asRecord(data.metadata)?.ticketTypeId,
      qrPayload?.ticketTypeId
    ) ?? null
  );
}

function resolveTicketRecordQuantity(data: Record<string, unknown>): number {
  const parsed = coerceNumber(data.quantity);
  if (typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0) {
    return Math.max(1, Math.round(parsed));
  }
  return 1;
}

function normalizeTicketTypeLookupKey(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function resolveTicketTypeNameFromRecord(data: Record<string, unknown>): string | null {
  const qrPayload =
    typeof data.qrPayload === "string" && data.qrPayload.trim().length > 0
      ? (() => {
          try {
            const parsed = JSON.parse(data.qrPayload) as Record<string, unknown>;
            return parsed && typeof parsed === "object" ? parsed : null;
          } catch {
            return null;
          }
        })()
      : null;
  return (
    firstString(
      data.ticketTypeName,
      data.ticket_type_name,
      asRecord(data.ticketType)?.name,
      asRecord(data.ticket)?.ticketTypeName,
      asRecord(data.purchase)?.ticketTypeName,
      asRecord(data.metadata)?.ticketTypeName,
      qrPayload?.ticketTypeName
    ) ?? null
  );
}

function resolveEventTicketTypeIdFromRecord(
  data: Record<string, unknown>,
  eventTicketTypes: EventTicketType[]
): string | null {
  const ticketTypeId = resolveTicketTypeIdFromRecord(data);
  if (ticketTypeId) {
    return ticketTypeId;
  }

  const ticketTypeNameKey = normalizeTicketTypeLookupKey(
    resolveTicketTypeNameFromRecord(data)
  );
  if (!ticketTypeNameKey) {
    return null;
  }

  const matchedTicketType = eventTicketTypes.find(
    (ticketType) => normalizeTicketTypeLookupKey(ticketType.name) === ticketTypeNameKey
  );
  return matchedTicketType?.id ?? null;
}

function formatTicketTypeAvailabilityMessage(remaining: number | null): string | null {
  if (remaining === null) {
    return null;
  }
  if (remaining <= 0) {
    return "Sold out";
  }
  if (remaining < 15) {
    return `Only ${remaining} remaining!`;
  }
  return null;
}

function TicketTypeSelect({
  id,
  label,
  value,
  options,
  onChange,
  compact = false,
  openUpwards = false
}: {
  id: string;
  label: string;
  value: string;
  options: TicketTypeSelectOption[];
  onChange: (nextValue: string) => void;
  compact?: boolean;
  openUpwards?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const selectedOption = options.find((option) => option.id === value) ?? options[0] ?? null;

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    const choices = Array.from(containerRef.current?.querySelectorAll<HTMLButtonElement>(
      '[role="option"]:not(:disabled)'
    ) ?? []);
    const selected = choices.find((option) => option.getAttribute("aria-selected") === "true");
    (selected ?? choices[0])?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (!choices.length || !containerRef.current?.contains(document.activeElement)) return;
      const index = choices.findIndex((option) => option === document.activeElement);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        choices[(index + step + choices.length) % choices.length]?.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  useEffect(() => {
    setIsOpen(false);
  }, [value]);

  if (!selectedOption) {
    return null;
  }

  return (
    <div
      className={`tailgate-details-ticket-picker${compact ? " is-compact" : ""}${
        openUpwards ? " is-upward" : ""
      }`}
      ref={containerRef}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
      }}
    >
      <span className="tailgate-details-sticky-cart-field-label">{label}</span>
      <button
        type="button"
        id={id}
        ref={triggerRef}
        className={`tailgate-details-ticket-picker-trigger${isOpen ? " is-open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? `${id}-listbox` : undefined}
        onClick={() => setIsOpen((current) => !current)}
      >
        <span className="tailgate-details-ticket-picker-trigger-copy">
          <strong>{selectedOption.name}</strong>
          <span>{selectedOption.priceLabel}</span>
          {selectedOption.availabilityLabel ? (
            <span className="tailgate-details-ticket-picker-trigger-chip">
              {selectedOption.availabilityLabel}
            </span>
          ) : null}
        </span>
        <span
          className={`tailgate-details-ticket-picker-chevron${isOpen ? " is-open" : ""}`}
          aria-hidden="true"
        />
      </button>
      {isOpen ? (
        <div
          id={`${id}-listbox`}
          role="listbox"
          aria-labelledby={id}
          className="tailgate-details-ticket-picker-menu"
        >
          {options.map((option) => {
            const isSelected = option.id === selectedOption.id;
            const isDisabled = option.disabled === true;
            return (
              <button
                key={option.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                aria-disabled={isDisabled}
                disabled={isDisabled}
                className={`tailgate-details-ticket-picker-option${
                  isSelected ? " is-selected" : ""
                }${isDisabled ? " is-disabled" : ""}`}
                onClick={() => {
                  if (isDisabled) {
                    return;
                  }
                  onChange(option.id);
                  setIsOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                <div className="tailgate-details-ticket-picker-option-copy">
                  <div className="tailgate-details-ticket-picker-option-copy-top">
                    <strong>{option.name}</strong>
                    <span>{option.priceLabel}</span>
                    {option.availabilityLabel || isSelected ? (
                      <span className="tailgate-details-ticket-picker-option-badges">
                        {option.availabilityLabel ? (
                          <span className="tailgate-details-ticket-picker-option-chip">
                            {option.availabilityLabel}
                          </span>
                        ) : null}
                        {isSelected ? (
                          <span className="tailgate-details-ticket-picker-option-check">Current</span>
                        ) : null}
                      </span>
                    ) : null}
                  </div>
                  {!compact && option.description ? <p>{option.description}</p> : null}
                </div>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function eventScrollBehavior() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}

function jumpToPanel(panel: HTMLElement | null) {
  if (!panel) return;
  panel.focus({ preventScroll: true });
  panel.scrollIntoView({
    block: "start",
    behavior: eventScrollBehavior()
  });
}

function guestInitials(name: string) {
  const parts = name.trim().split(/\s+/);
  return (parts[0].charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : "")).toUpperCase();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function normalizeLocationCandidate(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (/^places\/[\w/-]+$/i.test(trimmed)) {
      return undefined;
    }
    return trimmed;
  }

  const record = asRecord(value);
  if (!record) return undefined;

  return firstString(record.text, record.label, record.name, record.value);
}

function stringArrayFromUnknown(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function uniqueStrings(values: string[]) {
  const seen = new Set<string>();
  const unique: string[] = [];
  values.forEach((value) => {
    if (seen.has(value)) return;
    seen.add(value);
    unique.push(value);
  });
  return unique;
}

function createInviteIdentifier() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function coerceNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function resolveTicketTypeConfirmedSoldCountMap(
  value: unknown
): Record<string, number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }

  return Object.entries(value as Record<string, unknown>).reduce<Record<string, number>>(
    (accumulator, [ticketTypeId, rawCount]) => {
      const count = coerceNumber(rawCount);
      if (typeof count === "number" && Number.isFinite(count) && count > 0) {
        accumulator[ticketTypeId] = Math.max(0, Math.round(count));
      }
      return accumulator;
    },
    {}
  );
}

function normalizeDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const maybeTimestamp = value as { toDate?: () => Date; seconds?: number };
  if (typeof maybeTimestamp.toDate === "function") {
    try {
      const parsed = maybeTimestamp.toDate();
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    } catch {
      return null;
    }
  }

  if (typeof maybeTimestamp.seconds === "number") {
    const parsed = new Date(maybeTimestamp.seconds * 1000);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  return null;
}

function parseDurationPart(value: string) {
  if (!value.trim()) return 0;
  const parsed = Number(value.replace(/\D/g, ""));
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor(parsed));
}

function clampOpenFreePartySize(value: number) {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(Math.floor(value), MAX_OPEN_FREE_PARTY_SIZE));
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

function normalizeQuizQuestions(raw: unknown): QuizQuestion[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((value, index) => {
      const record = asRecord(value);
      if (!record) return null;
      const id = firstString(record.id) ?? `q${index + 1}`;
      const questionText = firstString(record.questionText) ?? "";
      const type = firstString(record.type) === "truefalse" ? "truefalse" : "multiple";
      const rawChoices = Array.isArray(record.choices) ? record.choices : [];
      const choices = rawChoices
        .map((choiceValue, choiceIndex) => {
          if (typeof choiceValue === "string") {
            return {
              id: String.fromCharCode(97 + choiceIndex),
              text: choiceValue
            } as QuizChoice;
          }
          const choiceRecord = asRecord(choiceValue);
          if (!choiceRecord) return null;
          const choiceId =
            firstString(choiceRecord.id) ?? String.fromCharCode(97 + choiceIndex);
          const choiceText = firstString(choiceRecord.text) ?? "";
          return { id: choiceId, text: choiceText } as QuizChoice;
        })
        .filter((choice): choice is QuizChoice => Boolean(choice));

      const normalizedChoices =
        choices.length > 0
          ? choices
          : type === "truefalse"
          ? [
              { id: "true", text: "True" },
              { id: "false", text: "False" }
            ]
          : [
              { id: "a", text: "" },
              { id: "b", text: "" },
              { id: "c", text: "" },
              { id: "d", text: "" }
            ];
      const correctChoiceId = firstString(record.correctChoiceId) ?? null;

      return {
        id,
        questionText,
        choices: normalizedChoices,
        correctChoiceId,
        type
      } as QuizQuestion;
    })
    .filter((question): question is QuizQuestion => Boolean(question));
}

function toPhoneDigits(value: string) {
  return value.replace(/\D/g, "").slice(0, 10);
}

function formatPhoneInput(value: string) {
  const digits = toPhoneDigits(value);
  const area = digits.slice(0, 3);
  const middle = digits.slice(3, 6);
  const last = digits.slice(6, 10);

  if (digits.length <= 3) return area;
  if (digits.length <= 6) return `(${area}) ${middle}`;
  return `(${area}) ${middle}-${last}`;
}

function sanitizeGuestCountInput(value: string) {
  return value.replace(/\D/g, "").slice(0, 2);
}

function normalizeInviteRsvpChoice(status?: string | null): GuestRsvpChoice {
  return normalizeStatus(status) === "Not Attending" ? "Not Attending" : "Attending";
}

function errorCodeValue(error: unknown): string {
  const raw =
    typeof (error as { code?: unknown })?.code === "string"
      ? (error as { code: string }).code
      : "";
  return raw.toLowerCase();
}

function errorMessageValue(error: unknown): string {
  return (
    (typeof (error as { message?: unknown })?.message === "string"
      ? (error as { message: string }).message
      : "") || ""
  ).toLowerCase();
}

function isUnauthenticatedError(error: unknown): boolean {
  const code = errorCodeValue(error);
  const message = errorMessageValue(error);
  return code.includes("unauthenticated") || message.includes("unauthenticated");
}

async function submitInviteRsvpViaHttp(payload: InviteRsvpPayload): Promise<void> {
  if (!submitInviteRsvpPublicUrl) {
    throw new Error("Missing Firebase project configuration for RSVP endpoint.");
  }

  const rateLimitKey = `public-rsvp:${payload.eventId}:${payload.guestId ?? "guest"}`;
  const rsvpBudget = consumeClientRateLimit(rateLimitKey, PUBLIC_RSVP_RATE_LIMIT_OPTIONS);
  if (!rsvpBudget.allowed) {
    throw new Error(
      `Too many RSVP attempts from this browser. Wait ${formatRateLimitRetryAfter(rsvpBudget.retryAfterMs)} and try again.`
    );
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json"
  };
  const appCheckToken = await getAppCheckTokenValue();
  if (appCheckToken) {
    headers["X-Firebase-AppCheck"] = appCheckToken;
  }

  const response = await fetch(submitInviteRsvpPublicUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });

  if (response.ok) {
    resetClientRateLimit(rateLimitKey);
    return;
  }

  const errorBody = (await response.json().catch(() => null)) as
    | { code?: string; message?: string }
    | null;
  const error = new Error(
    errorBody?.message || `HTTP ${response.status} saving RSVP failed.`
  ) as Error & { code?: string };
  error.code = errorBody?.code;
  throw error;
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

function toTimeInput(date: Date, timeZone?: string) { return dateTimeInputs(date, timeZone).time; }
function toDateInput(date: Date, timeZone?: string) { return dateTimeInputs(date, timeZone).date; }
function combineDateAndTime(date: string, time: string, timeZone?: string) { return eventDateTime(date, time, timeZone); }

function updateInlineEditStart(
  draft: InlineEditDraft,
  changes: Partial<Pick<InlineEditDraft, "eventDate" | "eventStartTime">>,
  timeZone?: string
) {
  const previousStart = combineDateAndTime(draft.eventDate, draft.eventStartTime, timeZone);
  const previousEnd = combineDateAndTime(draft.eventEndDate, draft.eventEndTime, timeZone);
  const nextDraft = { ...draft, ...changes };
  const nextStart = combineDateAndTime(nextDraft.eventDate, nextDraft.eventStartTime, timeZone);

  if (
    !previousStart ||
    !previousEnd ||
    !nextStart ||
    previousEnd.getTime() <= previousStart.getTime()
  ) {
    return nextDraft;
  }

  const shiftedEnd = new Date(
    nextStart.getTime() + (previousEnd.getTime() - previousStart.getTime())
  );
  return {
    ...nextDraft,
    eventEndDate: toDateInput(shiftedEnd, timeZone),
    eventEndTime: toTimeInput(shiftedEnd, timeZone)
  };
}

function parsePriceToCents(value: string) {
  const normalized = value.replace(/[^0-9.]/g, "");
  if (!normalized) return null;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  return Math.round(parsed * 100);
}

function parseCapacity(value: string) {
  if (!value.trim()) return null;
  const parsed = Number(value.trim());
  if (!Number.isFinite(parsed) || parsed < 1) return null;
  return Math.floor(parsed);
}

const buildTimelineWindow = eventTimelineWindow;

function resolveVisibilityType(raw: unknown): VisibilityType {
  if (raw === "private" || raw === "open_free" || raw === "open_paid") {
    return raw;
  }
  return "private";
}

function normalizeStatus(value: unknown): AttendeeStatus {
  const label = firstString(value) ?? "";
  const normalized = normalizedStatusMap[label.toLowerCase()];
  return normalized ?? "Pending";
}

function resolveAnonymousPlusGuests(
  attendee: Pick<
    AttendeeRecord,
    "plusGuestsAnonymousCount" | "additionalGuestCount" | "plusGuestsNoContactCount"
  >
): number {
  const candidates = [
    attendee.plusGuestsAnonymousCount,
    attendee.additionalGuestCount,
    attendee.plusGuestsNoContactCount
  ];

  for (const value of candidates) {
    const numeric =
      typeof value === "number"
        ? value
        : typeof value === "string"
        ? Number(value)
        : Number.NaN;
    if (Number.isFinite(numeric)) {
      return Math.max(0, Math.floor(numeric));
    }
  }

  return 0;
}

function isCoordinateString(value?: string | null): boolean {
  if (typeof value !== "string") {
    return false;
  }
  return coordinateRegex.test(value.trim());
}

function normalizeAttendees(
  rawAttendees: unknown,
  hostId: string,
  hostName: string
): AttendeeRecord[] {
  const attendeesRaw = Array.isArray(rawAttendees) ? rawAttendees : [];
  const seen = new Set<string>();
  const attendees: AttendeeRecord[] = attendeesRaw
    .map((entry, index): AttendeeRecord | null => {
      const record = asRecord(entry);
      if (!record) return null;

      const userId = firstString(record.userId, record.uid, record.id);
      const name = firstString(
        record.displayName,
        record.name,
        record.contact,
        record.email
      ) ?? `Guest ${index + 1}`;
      const isAdditionalGuestInvite = record.isAdditionalGuestInvite === true;
      const hasContactInfo =
        firstString(record.displayName, record.name, record.phone, record.email)?.length ?? 0;

      let status = normalizeStatus(record.status);
      if (isAdditionalGuestInvite && hasContactInfo > 0 && status !== "Not Attending") {
        status = "Attending";
      }
      if (userId && userId === hostId && !isAdditionalGuestInvite) {
        status = "Host";
      }

      const id =
        firstString(record.id, record.token) ??
        `${userId ?? "guest"}-${index}-${name}`;
      if (seen.has(id)) return null;
      seen.add(id);

      return {
        id,
        token: firstString(record.token),
        userId,
        name,
        status,
        phone: firstString(record.phone),
        email: firstString(record.email),
        plusGuestsAnonymousCount:
          coerceNumber(record.plusGuestsAnonymousCount) ??
          firstString(record.plusGuestsAnonymousCount),
        additionalGuestCount:
          coerceNumber(record.additionalGuestCount) ??
          firstString(record.additionalGuestCount),
        plusGuestsNoContactCount:
          coerceNumber(record.plusGuestsNoContactCount) ??
          firstString(record.plusGuestsNoContactCount),
        isAdditionalGuestInvite,
        invitedByGuestId: firstString(record.invitedByGuestId)
      };
    })
    .filter((attendee): attendee is AttendeeRecord => attendee !== null);

  const hostExists = attendees.some(
    (attendee) =>
      attendee.isAdditionalGuestInvite !== true &&
      (attendee.userId === hostId || attendee.status === "Host")
  );
  if (!hostExists && hostId) {
    attendees.unshift({
      id: `host-${hostId}`,
      userId: hostId,
      name: hostName || "Host",
      status: "Host"
    });
  }

  return attendees;
}

function resolveLocationString(location: unknown): string | undefined {
  const label = resolveLocationLabel(location);
  return label.length > 0 ? label : undefined;
}

function resolveLocationCoords(
  locationRaw: unknown,
  locationCoordsRaw: unknown
): { lat: number; lng: number } | null {
  const locationRecord = asRecord(locationRaw);
  const locationCoordsRecord = asRecord(locationCoordsRaw);

  const lat =
    coerceNumber(locationCoordsRecord?.lat) ?? coerceNumber(locationRecord?.lat);
  const lng =
    coerceNumber(locationCoordsRecord?.lng) ?? coerceNumber(locationRecord?.lng);

  if (typeof lat === "number" && typeof lng === "number") {
    return { lat, lng };
  }

  const locationString = resolveLocationString(locationRaw);
  if (locationString) {
    const matches = locationString.match(
      /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/
    );
    if (matches) {
      return { lat: Number(matches[1]), lng: Number(matches[2]) };
    }
  }

  return null;
}

function resolveExactPinCoords(locationRaw: unknown): { lat: number; lng: number } | null {
  const locationRecord = asRecord(locationRaw);
  const pin = asRecord(locationRecord?.pin) as LocationPin | null;
  const lat = coerceNumber(pin?.lat);
  const lng = coerceNumber(pin?.lng);
  if (typeof lat === "number" && typeof lng === "number") {
    return { lat, lng };
  }
  return null;
}

function buildMapEmbedUrl(query: string, mapsApiKey: string): string | null {
  if (!mapsApiKey) return null;
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return null;
  const url = new URL("https://www.google.com/maps/embed/v1/place");
  url.searchParams.set("key", mapsApiKey);
  url.searchParams.set("q", trimmedQuery);
  url.searchParams.set("zoom", "14");
  return url.toString();
}

function resolveCoverImageUrls(data: Record<string, unknown>): string[] {
  const cover = asRecord(data.cover);
  const media = asRecord(data.media);

  const singles = [
    firstString(
      data.coverImageUrl,
      data.coverPhotoUrl,
      data.heroImageUrl,
      data.bannerImageUrl,
      data.imageUrl,
      data.photoURL,
      data.photoUrl,
      cover?.url,
      cover?.imageUrl,
      cover?.downloadUrl,
      cover?.src,
      media?.coverImageUrl,
      media?.imageUrl
    )
  ].filter((value): value is string => Boolean(value));

  const arrays = [
    ...stringArrayFromUnknown(data.coverImageUrls),
    ...stringArrayFromUnknown(data.imageUrls),
    ...stringArrayFromUnknown(cover?.imageUrls),
    ...stringArrayFromUnknown(cover?.coverImageUrls),
    ...stringArrayFromUnknown(media?.coverImageUrls),
    ...stringArrayFromUnknown(media?.imageUrls)
  ];

  return uniqueStrings([...singles, ...arrays]);
}

function isHttpUrl(value: string) {
  return /^https?:\/\//i.test(value);
}

function inferMimeTypeFromValue(value: string) {
  const lower = value.toLowerCase();
  if (lower.includes(".png")) return "image/png";
  if (lower.includes(".webp")) return "image/webp";
  if (lower.includes(".gif")) return "image/gif";
  if (lower.includes(".heic")) return "image/heic";
  return "image/jpeg";
}

function toInlineImageUrl(urlValue: string) {
  if (!isHttpUrl(urlValue)) return urlValue;

  try {
    const parsed = new URL(urlValue);
    const isFirebaseStorageHost =
      parsed.hostname === "firebasestorage.googleapis.com" ||
      parsed.hostname === "storage.googleapis.com";
    if (!isFirebaseStorageHost) return urlValue;

    if (!parsed.searchParams.has("alt")) {
      parsed.searchParams.set("alt", "media");
    }
    if (!parsed.searchParams.has("response-content-disposition")) {
      parsed.searchParams.set("response-content-disposition", "inline");
    }
    if (!parsed.searchParams.has("response-content-type")) {
      parsed.searchParams.set("response-content-type", inferMimeTypeFromValue(urlValue));
    }

    return parsed.toString();
  } catch {
    return urlValue;
  }
}

function extractStoragePathFromValue(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (!isHttpUrl(trimmed)) {
    return trimmed.replace(/^\/+/, "");
  }

  try {
    const parsed = new URL(trimmed);
    const oSegmentMatch = parsed.pathname.match(/\/o\/(.+)$/);
    if (oSegmentMatch?.[1]) {
      return decodeURIComponent(oSegmentMatch[1]);
    }

    if (parsed.hostname === "storage.googleapis.com") {
      const segments = parsed.pathname.split("/").filter(Boolean);
      if (segments.length >= 2) {
        return decodeURIComponent(segments.slice(1).join("/"));
      }
    }
  } catch {
    return null;
  }

  return null;
}

function resolveTicketSalesCloseAt(
  data: Record<string, unknown>,
  startDateTime: Date | null
): Date | null {
  const daysBefore =
    coerceNumber(data.ticketSalesCloseDaysBefore) ?? coerceNumber(data.ticketSalesCutoffDays);
  if (typeof daysBefore === "number" && startDateTime) {
    return new Date(startDateTime.getTime() - Math.max(0, daysBefore) * DAY_IN_MS);
  }

  const direct =
    normalizeDate(data.ticketSalesCloseAt) ??
    normalizeDate(data.ticketSalesCutoffAt) ??
    normalizeDate(data.salesCloseAt);
  if (direct) return direct;
  return null;
}

function resolveCoHostInvites(value: unknown): CoHostInviteRecord[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => {
      const record = asRecord(entry);
      if (!record) return null;
      const phoneNumberCanonical = firstString(record.phoneNumberCanonical);
      if (!phoneNumberCanonical) return null;
      return {
        phoneNumberCanonical,
        phoneNumberDisplay:
          firstString(record.phoneNumberDisplay) ?? formatPhoneInput(phoneNumberCanonical),
        invitedAt: normalizeDate(record.invitedAt),
        invitedByUserId: firstString(record.invitedByUserId) ?? null
      } as CoHostInviteRecord;
    })
    .filter((entry): entry is CoHostInviteRecord => Boolean(entry));
}

function resolveEventQuiz(data: Record<string, unknown>) {
  const quizRecord = asRecord(data.quiz);
  if (!quizRecord) return null;

  const questions = normalizeQuizQuestions(quizRecord.questions);
  if (questions.length === 0) return null;

  return {
    title: firstString(quizRecord.title) ?? "",
    questions
  };
}

function toDetailFromFirestore(id: string, data: Record<string, unknown>): TailgateDetail {
  const hostId = firstString(data.hostId, data.hostUserId, data.ownerId) ?? "";
  const hostName = firstString(data.hostName, data.displayName) ?? "Host";
  const startDateTime =
    normalizeDate(data.dateTime) ??
    normalizeDate(data.startDateTime) ??
    normalizeDate(data.startAt) ??
    normalizeDate(data.createdAt);
  const endDateTime =
    normalizeDate(data.endDateTime) ??
    normalizeDate(data.endAt) ??
    normalizeDate(data.eventEndAt) ??
    normalizeDate(data.tailgateEndAt);
  const visibilityType = resolveVisibilityType(data.visibilityType);
  const priceCents = coerceNumber(data.priceCents) ?? coerceNumber(data.ticketPriceCents);
  const currency = firstString(data.currency) ?? "USD";
  const ticketTypes = getActiveEventTicketTypes({
    visibilityType,
    eventId: id,
    priceCents,
    currency,
    capacity: data.capacity,
    ticketTypes: data.ticketTypes
  });
  const ticketTypeConfirmedSoldCount = resolveTicketTypeConfirmedSoldCountMap(
    data.ticketTypeConfirmedSoldCount
  );
  const ticketTypeConfirmedSoldTotal = Object.values(ticketTypeConfirmedSoldCount).reduce(
    (sum, count) => sum + count,
    0
  );
  const ticketsSold =
    coerceNumber(data.confirmedPaidCount) ??
    (ticketTypeConfirmedSoldTotal > 0 ? ticketTypeConfirmedSoldTotal : undefined) ??
    coerceNumber(data.ticketsSold) ??
    coerceNumber(data.rsvpsConfirmed) ??
    0;
  const ticketSalesCloseAt = resolveTicketSalesCloseAt(data, startDateTime);
  const quiz = resolveEventQuiz(data);

  return {
    id,
    eventName: firstString(data.eventName, data.name, data.title) ?? "Untitled Tailgate",
    description: firstString(data.description),
    coverImageUrls: resolveCoverImageUrls(data),
    hostId,
    hostName,
    coHostIds: Array.isArray(data.coHostIds)
      ? data.coHostIds.filter((value): value is string => typeof value === "string")
      : [],
    coHostInvites: resolveCoHostInvites(data.coHostInvites),
    startDateTime,
    endDateTime,
    timeZone: validTimeZone(data.timeZone),
    locationRaw: data.location,
    locationSummary:
      firstString(
        normalizeLocationCandidate(data.locationSummary),
        normalizeLocationCandidate(data.locationName),
        normalizeLocationCandidate(data.placeName),
        normalizeLocationCandidate(data.businessName),
        normalizeLocationCandidate(data.siteName),
        normalizeLocationCandidate(data.venueName)
      ) ?? resolveLocationString(data.location),
    locationCoords: resolveLocationCoords(data.location, data.locationCoords),
    attendees: normalizeAttendees(data.attendees, hostId, hostName),
    draftInvitees: normalizeAttendees(data.draftInvitees, "", ""),
    inviteDeliveryMode: firstString(data.inviteDeliveryMode),
    visibilityType,
    allowGuestPlusOnInvite: data.allowGuestPlusOnInvite === true,
    maxAdditionalGuestsPerInvite: coerceNumber(data.maxAdditionalGuestsPerInvite),
    capacity: coerceNumber(data.capacity),
    ticketPriceCents: priceCents,
    ticketTypes,
    ticketSalesCloseAt,
    currency,
    ticketTypeConfirmedSoldCount,
    ticketsSold,
    grossRevenueCents: coerceNumber(data.grossRevenueCents),
    platformFeeRevenueCents: coerceNumber(data.platformFeeRevenueCents),
    purchaseCount:
      coerceNumber(data.purchaseCount) ?? coerceNumber(data.confirmedPurchaseCount),
    checkedInCount: coerceNumber(data.checkedInCount),
    status: firstString(data.status, data.eventStatus),
    cancelledAt: normalizeDate(data.cancelledAt),
    eventTargetTime:
      normalizeDate(data.eventTargetTime) ?? normalizeDate(data.gameTime),
    timelineEnabled: data.timelineEnabled === true || data.schedulePublished === true,
    schedulePublished: data.schedulePublished === true,
    quiz,
    expectations: asRecord(data.expectations) as TailgateDetail["expectations"]
  };
}

function toDetailFromMock(event: TailgateEvent): TailgateDetail {
  const ticketTypes = getActiveEventTicketTypes({
    visibilityType: event.visibilityType,
    eventId: event.id,
    priceCents: event.ticketPriceCents,
    currency: event.currency ?? "USD",
    capacity: event.capacity,
    ticketTypes: event.ticketTypes
  });
  const attendees: AttendeeRecord[] = [];
  attendees.push({
    id: `host-${event.hostUserId}`,
    userId: event.hostUserId,
    name: "Host",
    status: "Host"
  });
  for (let index = 0; index < (event.rsvpsConfirmed ?? 0); index += 1) {
    attendees.push({
      id: `going-${index}`,
      name: `Attendee ${index + 1}`,
      status: "Attending"
    });
  }
  for (let index = 0; index < (event.rsvpsPending ?? 0); index += 1) {
    attendees.push({
      id: `pending-${index}`,
      name: `Pending Guest ${index + 1}`,
      status: "Pending"
    });
  }

  return {
    id: event.id,
    eventName: event.name,
    coverImageUrls: event.coverImageUrl ? [event.coverImageUrl] : [],
    hostId: event.hostUserId,
    hostName: "Host",
    coHostIds: [],
    coHostInvites: [],
    timeZone: event.timeZone,
    startDateTime: event.startDateTime,
    endDateTime: event.endDateTime,
    locationRaw: event.locationSummary,
    locationSummary: event.locationSummary,
    locationCoords: null,
    attendees,
    visibilityType: event.visibilityType,
    allowGuestPlusOnInvite: false,
    maxAdditionalGuestsPerInvite: undefined,
    capacity: event.capacity,
    ticketPriceCents: event.ticketPriceCents,
    ticketTypes,
    ticketSalesCloseAt: null,
    currency: event.currency ?? "USD",
    ticketTypeConfirmedSoldCount: {},
    ticketsSold: event.ticketsSold ?? event.rsvpsConfirmed ?? 0,
    grossRevenueCents: event.grossRevenueCents,
    platformFeeRevenueCents: event.platformFeeRevenueCents,
    purchaseCount: event.purchaseCount,
    checkedInCount: undefined,
    status: event.status,
    cancelledAt: null,
    eventTargetTime: event.startDateTime,
    timelineEnabled: false,
    schedulePublished: false,
    quiz: null,
    expectations: {}
  };
}

function resolveStatus(detail: TailgateDetail, now = new Date()): TailgateStatus {
  const raw = (detail.status ?? "").toLowerCase();
  if (raw === "cancelled") return "cancelled";
  if (raw === "live") return "live";
  if (detail.startDateTime && detail.startDateTime.getTime() < now.getTime()) return "past";
  return "upcoming";
}

export default function TailgateDetails() {
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { confirm, alert: showDialogAlert } = useDialog();
  const attendeeSectionRef = useRef<HTMLDivElement | null>(null);
  const inviteSectionRef = useRef<HTMLDivElement | null>(null);
  const editSectionRef = useRef<HTMLElement | null>(null);
  const timelineSectionRef = useRef<HTMLElement | null>(null);
  const quizSectionRef = useRef<HTMLElement | null>(null);
  const eventSnapshotSectionRef = useRef<HTMLElement | null>(null);
  const participationSectionRef = useRef<HTMLDivElement | null>(null);
  const handledEditRouteRef = useRef(false);
  const attemptedCoverImageResolutionRef = useRef<Set<string>>(new Set());
  const attemptedCoverBlobFallbackRef = useRef<Set<string>>(new Set());
  const createdCoverBlobUrlsRef = useRef<string[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<TailgateDetail | null>(null);
  const [attendeeFilter, setAttendeeFilter] = useState<AttendeeFilterKey>("All");
  const [rsvpSaving, setRsvpSaving] = useState(false);
  const [rsvpPendingChoice, setRsvpPendingChoice] = useState<GuestRsvpChoice | null>(null);
  const [rsvpError, setRsvpError] = useState<string | null>(null);
  const [rsvpSuccess, setRsvpSuccess] = useState<string | null>(null);
  const [rsvpDraftChoice, setRsvpDraftChoice] = useState<GuestRsvpChoice>("Attending");
  const [inviteGuestCount, setInviteGuestCount] = useState("0");
  const [invitePlusGuests, setInvitePlusGuests] = useState<PlusGuestDraft[]>([]);
  const [openFreePartySize, setOpenFreePartySize] = useState(1);
  const [pinning, setPinning] = useState(false);
  const [isCheckoutLoading, setIsCheckoutLoading] = useState(false);
  const [selectedTicketTypeId, setSelectedTicketTypeId] = useState<string | null>(null);
  const [ticketQuantity, setTicketQuantity] = useState(1);
  const [ticketCheckState, setTicketCheckState] = useState<TicketCheckState>("loading");
  const [hasConfirmedTicket, setHasConfirmedTicket] = useState(false);
  const [confirmedTicketCount, setConfirmedTicketCount] = useState(0);
  const [confirmedTicketCountByType, setConfirmedTicketCountByType] = useState<Record<string, number>>({});
  const [liveCheckedInCount, setLiveCheckedInCount] = useState<number | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutPurchaseStatus, setCheckoutPurchaseStatus] =
    useState<CheckoutPurchaseStatus>(null);
  const [checkoutPurchaseLoading, setCheckoutPurchaseLoading] = useState(false);
  const [timelineSteps, setTimelineSteps] = useState<TimelineStep[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(true);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const [timelineDraft, setTimelineDraft] = useState<TimelineDraft>({
    title: "",
    description: "",
    startTime: "09:00",
    durationHours: "0",
    durationMinutes: "0",
    durationSeconds: "0"
  });
  const [editingTimelineId, setEditingTimelineId] = useState<string | null>(null);
  const [timelineSaving, setTimelineSaving] = useState(false);
  const [publishingTimeline, setPublishingTimeline] = useState(false);
  const [enablingTimeline, setEnablingTimeline] = useState(false);
  const [quizLoading, setQuizLoading] = useState(true);
  const [quizSaving, setQuizSaving] = useState(false);
  const [quizError, setQuizError] = useState<string | null>(null);
  const [quizSuccess, setQuizSuccess] = useState<string | null>(null);
  const [quizDocId, setQuizDocId] = useState<string | null>(null);
  const [quizTitle, setQuizTitle] = useState("");
  const [quizTitleError, setQuizTitleError] = useState("");
  const [quizQuestions, setQuizQuestions] = useState<QuizQuestion[]>([
    createEmptyQuizQuestion([])
  ]);
  const [currentQuizQuestionIndex, setCurrentQuizQuestionIndex] = useState(0);
  const [quizErrors, setQuizErrors] = useState<Record<number, QuizQuestionError>>({});
  const [quizValidationMessage, setQuizValidationMessage] = useState<string | null>(null);
  const [showQuizEditor, setShowQuizEditor] = useState(false);
  const [eventStartInput, setEventStartInput] = useState("09:00");
  const [activeCoverIndex, setActiveCoverIndex] = useState(0);
  const [resolvedCoverImageUrlsByRaw, setResolvedCoverImageUrlsByRaw] = useState<
    Record<string, string>
  >({});
  const [blobCoverImageUrlsByRaw, setBlobCoverImageUrlsByRaw] = useState<
    Record<string, string>
  >({});
  const [loadedCoverImagesByKey, setLoadedCoverImagesByKey] = useState<Record<string, boolean>>(
    {}
  );
  const [coverImageLoadErrorsByRaw, setCoverImageLoadErrorsByRaw] = useState<
    Record<string, string>
  >({});
  const [recoveringCoverImageByRaw, setRecoveringCoverImageByRaw] = useState<
    Record<string, boolean>
  >({});
  const [isInlineEditing, setIsInlineEditing] = useState(false);
  const [inlineEditSaving, setInlineEditSaving] = useState(false);
  const [inlineEditError, setInlineEditError] = useState<string | null>(null);
  const [inlineEditSuccess, setInlineEditSuccess] = useState<string | null>(null);
  const [inlineEditDraft, setInlineEditDraft] = useState<InlineEditDraft>({
    eventName: "",
    description: "",
    eventDate: "",
    eventStartTime: "",
    eventEndDate: "",
    eventEndTime: "",
    locationSummary: "",
    ticketPrice: "",
    capacity: ""
  });
  const [inlineEditTicketTypes, setInlineEditTicketTypes] = useState<InlineEditTicketTypeDraft[]>(
    []
  );
  const [guestInviteDraft, setGuestInviteDraft] = useState<GuestInviteDraft>({
    name: "",
    phone: "",
    email: ""
  });
  const [guestSearchQuery, setGuestSearchQuery] = useState("");
  const [guestInviteSaving, setGuestInviteSaving] = useState(false);
  const [guestInviteError, setGuestInviteError] = useState<string | null>(null);
  const [guestInviteSuccess, setGuestInviteSuccess] = useState<string | null>(null);
  const [isHostBroadcastComposerOpen, setIsHostBroadcastComposerOpen] = useState(false);
  const [hostBroadcastMessage, setHostBroadcastMessage] = useState("");
  const [hostBroadcastSending, setHostBroadcastSending] = useState(false);
  const [hostBroadcastFeedback, setHostBroadcastFeedback] =
    useState<HostBroadcastFeedback | null>(null);
  const [coHostPhoneDraft, setCoHostPhoneDraft] = useState("");
  const [coHostFeedback, setCoHostFeedback] = useState<HostBroadcastFeedback | null>(null);
  const [coHostMutation, setCoHostMutation] = useState<{
    id: string;
    action: "add" | "remove";
  } | null>(null);
  const [coHostProfiles, setCoHostProfiles] = useState<Record<string, CoHostProfile>>({});
  const [copyEventSaving, setCopyEventSaving] = useState(false);
  const [copyEventFeedback, setCopyEventFeedback] =
    useState<HostBroadcastFeedback | null>(null);
  const [isContactHostComposerOpen, setIsContactHostComposerOpen] = useState(false);
  const [contactHostMessage, setContactHostMessage] = useState("");
  const [contactHostSending, setContactHostSending] = useState(false);
  const [contactHostFeedback, setContactHostFeedback] =
    useState<HostBroadcastFeedback | null>(null);
  const [isCancelTailgateModalOpen, setIsCancelTailgateModalOpen] = useState(false);
  const [cancelTailgateSubmitting, setCancelTailgateSubmitting] = useState(false);
  const [cancelTailgateFeedback, setCancelTailgateFeedback] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);
  const rawCoverImageUrls = useMemo(() => detail?.coverImageUrls ?? [], [detail?.coverImageUrls]);

  const clearCreatedCoverBlobUrls = () => {
    createdCoverBlobUrlsRef.current.forEach((blobUrl) => URL.revokeObjectURL(blobUrl));
    createdCoverBlobUrlsRef.current = [];
  };

  const getDisplayCoverImageUrl = (rawUrl: string) => {
    const normalized = rawUrl.trim();
    const resolved =
      blobCoverImageUrlsByRaw[rawUrl] ??
      blobCoverImageUrlsByRaw[normalized] ??
      resolvedCoverImageUrlsByRaw[rawUrl] ??
      resolvedCoverImageUrlsByRaw[normalized] ??
      normalized;
    return toInlineImageUrl(resolved);
  };

  const canBrowserDecodeBlob = async (blob: Blob) =>
    await new Promise<boolean>((resolve) => {
      const objectUrl = URL.createObjectURL(blob);
      const image = new Image();
      image.onload = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(true);
      };
      image.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(false);
      };
      image.src = objectUrl;
    });

  const blobLooksLikeHeif = async (blob: Blob) => {
    try {
      const buffer = await blob.slice(0, 128).arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (bytes.length < 12) return false;

      const toAscii = (start: number, length: number) =>
        Array.from(bytes.slice(start, start + length))
          .map((byte) => String.fromCharCode(byte))
          .join("");

      const fileTypeBox = toAscii(4, 4).toLowerCase();
      if (fileTypeBox !== "ftyp") return false;

      const header = toAscii(8, Math.max(0, bytes.length - 8)).toLowerCase();
      return /(heic|heix|hevc|heim|heis|mif1|msf1)/.test(header);
    } catch {
      return false;
    }
  };

  const convertHeifBlobWithHeicTo = async (blob: Blob) => {
    try {
      const converterModule = await import("heic-to");
      const convertHeic = converterModule.heicTo as (args: {
        blob: Blob;
        type: string;
        quality?: number;
      }) => Promise<Blob>;
      const convertedBlob = await convertHeic({
        blob,
        type: "image/jpeg",
        quality: 0.92
      });
      if (!(convertedBlob instanceof Blob)) return null;
      const convertedDecodable = await canBrowserDecodeBlob(convertedBlob);
      return convertedDecodable ? convertedBlob : null;
    } catch {
      return null;
    }
  };

  const convertHeifBlobWithHeic2Any = async (blob: Blob) => {
    try {
      const converterModule = await import("heic2any");
      const convertHeicToAny = converterModule.default as (
        options: Record<string, unknown>
      ) => Promise<Blob | Blob[]>;
      const converted = await convertHeicToAny({
        blob,
        toType: "image/jpeg",
        quality: 0.92
      });
      const convertedBlob = Array.isArray(converted) ? converted[0] : converted;
      if (!(convertedBlob instanceof Blob)) return null;
      const convertedDecodable = await canBrowserDecodeBlob(convertedBlob);
      return convertedDecodable ? convertedBlob : null;
    } catch {
      return null;
    }
  };

  const convertBlobToJpegIfNeeded = async (blob: Blob) => {
    const alreadyDecodable = await canBrowserDecodeBlob(blob);
    if (alreadyDecodable) return blob;
    const looksLikeHeif = await blobLooksLikeHeif(blob);
    if (!looksLikeHeif) return null;

    const convertedWithHeicTo = await convertHeifBlobWithHeicTo(blob);
    if (convertedWithHeicTo) return convertedWithHeicTo;

    return await convertHeifBlobWithHeic2Any(blob);
  };

  const createCoverBlobFallback = async (rawUrl: string) => {
    if (!firebaseStorage) return false;
    const candidate = getDisplayCoverImageUrl(rawUrl);
    const normalizedCandidate = candidate.trim();
    if (!normalizedCandidate) return false;
    if (normalizedCandidate.startsWith("blob:") || normalizedCandidate.startsWith("data:")) {
      return false;
    }
    if (attemptedCoverBlobFallbackRef.current.has(normalizedCandidate)) return false;
    attemptedCoverBlobFallbackRef.current.add(normalizedCandidate);

    try {
      const candidateStoragePath =
        extractStoragePathFromValue(rawUrl) ?? extractStoragePathFromValue(normalizedCandidate);
      let blob: Blob | null = null;

      if (candidateStoragePath) {
        try {
          blob = await getBlob(ref(firebaseStorage, candidateStoragePath));
        } catch {
          blob = null;
        }
      }

      if (!blob) {
        const response = await fetch(normalizedCandidate);
        if (!response.ok) return false;
        blob = await response.blob();
      }

      if (blob.size <= 0) return false;
      if (
        blob.type.startsWith("text/") ||
        blob.type.includes("json") ||
        blob.type.includes("xml")
      ) {
        return false;
      }

      const typedBlob =
        blob.type && blob.type.startsWith("image/")
          ? blob
          : new Blob([blob], { type: inferMimeTypeFromValue(normalizedCandidate) });
      const renderableBlob = await convertBlobToJpegIfNeeded(typedBlob);
      if (!(renderableBlob instanceof Blob)) return false;
      const blobUrl = URL.createObjectURL(renderableBlob);
      createdCoverBlobUrlsRef.current.push(blobUrl);

      const normalizedRaw = rawUrl.trim();
      setBlobCoverImageUrlsByRaw((previous) => ({
        ...previous,
        [rawUrl]: blobUrl,
        [normalizedRaw]: blobUrl,
        [normalizedCandidate]: blobUrl
      }));
      return true;
    } catch {
      return false;
    }
  };

  useEffect(
    () => () => {
      clearCreatedCoverBlobUrls();
    },
    []
  );

  useEffect(() => {
    if (!id) {
      setError("Missing tailgate id.");
      setLoading(false);
      return;
    }

    if (!db) {
      const mock = import.meta.env.VITE_E2E_MOCK_FIREBASE === "true" && mockTailgates.find((event) => event.id === id);
      if (!mock) {
        setError("Tailgate not found.");
      } else {
        setDetail(toDetailFromMock(mock));
      }
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    const eventRef = doc(db, "tailgateEvents", id);
    const unsubscribe = onSnapshot(
      eventRef,
      (snapshot) => {
        if (!snapshot.exists()) {
          setDetail(null);
          setError("Tailgate not found.");
          setLoading(false);
          return;
        }
        setDetail(toDetailFromFirestore(snapshot.id, snapshot.data() as Record<string, unknown>));
        setLoading(false);
      },
      (snapshotError) => {
        console.error("Failed to load tailgate details", snapshotError);
        setError(snapshotError instanceof Error ? snapshotError.message : "Failed to load details.");
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [id]);

  useEffect(() => {
    setActiveCoverIndex(0);
    attemptedCoverImageResolutionRef.current.clear();
    attemptedCoverBlobFallbackRef.current.clear();
    setResolvedCoverImageUrlsByRaw({});
    setBlobCoverImageUrlsByRaw({});
    setLoadedCoverImagesByKey({});
    setCoverImageLoadErrorsByRaw({});
    setRecoveringCoverImageByRaw({});
    clearCreatedCoverBlobUrls();
  }, [detail?.id]);

  useEffect(() => {
    const storageService = firebaseStorage;
    if (!storageService || rawCoverImageUrls.length === 0) return;
    let isCancelled = false;

    const uniqueRawUrls = Array.from(
      new Set(
        rawCoverImageUrls
          .map((url) => url.trim())
          .filter((url) => url.length > 0)
      )
    );

    const urlsToResolve = uniqueRawUrls.filter((rawUrl) => {
      if (resolvedCoverImageUrlsByRaw[rawUrl]) return false;
      if (attemptedCoverImageResolutionRef.current.has(rawUrl)) return false;
      if (!isHttpUrl(rawUrl)) return true;
      return (
        rawUrl.includes("firebasestorage.googleapis.com") ||
        rawUrl.includes("storage.googleapis.com")
      );
    });
    if (urlsToResolve.length === 0) return;

    const resolveUrlFromStorage = async (rawUrl: string) => {
      const normalized = rawUrl.replace(/^\/+/, "");
      try {
        if (!isHttpUrl(normalized)) {
          return await getDownloadURL(ref(storageService, normalized));
        }
        if (
          normalized.includes("firebasestorage.googleapis.com") ||
          normalized.includes("storage.googleapis.com")
        ) {
          return await getDownloadURL(ref(storageService, normalized));
        }
        return normalized;
      } catch {
        return rawUrl;
      }
    };

    const resolveUrls = async () => {
      const mappedEntries = await Promise.all(
        urlsToResolve.map(async (rawUrl) => {
          attemptedCoverImageResolutionRef.current.add(rawUrl);
          const resolvedUrl = await resolveUrlFromStorage(rawUrl);
          return [rawUrl, resolvedUrl] as const;
        })
      );

      if (isCancelled) return;
      const nextMap: Record<string, string> = {};
      mappedEntries.forEach(([rawUrl, resolvedUrl]) => {
        if (!resolvedUrl) return;
        const normalizedRaw = rawUrl.trim();
        nextMap[rawUrl] = resolvedUrl;
        nextMap[normalizedRaw] = resolvedUrl;
      });

      if (Object.keys(nextMap).length > 0) {
        setResolvedCoverImageUrlsByRaw((previous) => ({
          ...previous,
          ...nextMap
        }));
      }
    };

    void resolveUrls();

    return () => {
      isCancelled = true;
    };
  }, [rawCoverImageUrls, resolvedCoverImageUrlsByRaw]);

  useEffect(() => {
    setIsInlineEditing(false);
    setInlineEditError(null);
    setInlineEditSuccess(null);
  }, [detail?.id]);

  const isHostUser = useMemo(() => {
    if (!detail || !user?.uid) return false;
    return detail.hostId === user.uid || detail.coHostIds.includes(user.uid);
  }, [detail, user?.uid]);
  const canReadSchedule = Boolean(
    user?.uid && detail && detail.id === id && (isHostUser || detail.schedulePublished)
  );

  useEffect(() => {
    if (!id) {
      setTimelineSteps([]);
      setTimelineLoading(false);
      setTimelineError("Missing tailgate id.");
      return;
    }
    if (!db || !canReadSchedule) {
      setTimelineSteps([]);
      setTimelineLoading(false);
      setTimelineError(null);
      return;
    }

    setTimelineLoading(true);
    setTimelineError(null);
    const scheduleQuery = query(
      collection(db, "tailgateEvents", id, "schedule"),
      orderBy("timestampStart")
    );
    const unsubscribe = onSnapshot(
      scheduleQuery,
      (snapshot) => {
        const nextSteps = snapshot.docs.map((snapshotDoc) => {
          const data = snapshotDoc.data() as Record<string, unknown>;
          return {
            id: snapshotDoc.id,
            title: firstString(data.title) ?? "Untitled step",
            description: firstString(data.description),
            timestampStart: normalizeDate(data.timestampStart) ?? new Date(0),
            timestampEnd: normalizeDate(data.timestampEnd)
          } as TimelineStep;
        });
        setTimelineSteps(nextSteps);
        setTimelineLoading(false);
        setTimelineError(null);
      },
      (snapshotError) => {
        console.error("Failed to load timeline steps", snapshotError);
        setTimelineLoading(false);
        setTimelineError("Unable to load timeline.");
      }
    );

    return () => unsubscribe();
  }, [id, canReadSchedule, user?.uid]);

  // A host editing trivia shouldn't lose a draft when an unrelated guest update
  // refreshes the event snapshot. Keep a fresh fallback without resubscribing.
  const fallbackQuiz = useRef(detail?.quiz);
  useEffect(() => {
    fallbackQuiz.current = detail?.quiz;
  }, [detail?.quiz]);

  useEffect(() => {
    if (!id) {
      setQuizLoading(false);
      setQuizError("Missing tailgate id.");
      return;
    }

    if (detail?.visibilityType !== "private" || detail.id !== id || !isHostUser) {
      setQuizLoading(false);
      setQuizError(null);
      setQuizDocId(null);
      setQuizTitle("");
      setQuizTitleError("");
      setQuizQuestions([createEmptyQuizQuestion([])]);
      setCurrentQuizQuestionIndex(0);
      setQuizErrors({});
      setQuizValidationMessage(null);
      return;
    }

    if (!db) {
      setQuizLoading(false);
      setQuizError("Quiz is unavailable in this environment.");
      return;
    }

    setQuizLoading(true);
    setQuizError(null);
    const quizzesCollection = collection(db, "tailgateEvents", id, "quizzes");
    const unsubscribe = onSnapshot(
      quizzesCollection,
      (snapshot) => {
        if (snapshot.empty) {
          const fallbackQuestions = fallbackQuiz.current?.questions ?? [];
          setQuizDocId(null);
          setQuizTitle(fallbackQuiz.current?.title ?? "");
          setQuizTitleError("");
          setQuizQuestions(
            fallbackQuestions.length > 0 ? fallbackQuestions : [createEmptyQuizQuestion([])]
          );
          setCurrentQuizQuestionIndex(0);
          setQuizErrors({});
          setQuizValidationMessage(null);
          setQuizLoading(false);
          return;
        }

        const sortedDocs = [...snapshot.docs].sort((left, right) => {
          const leftData = left.data() as Record<string, unknown>;
          const rightData = right.data() as Record<string, unknown>;
          const leftDate =
            normalizeDate(leftData.updatedAt) ??
            normalizeDate(leftData.createdAt) ??
            new Date(0);
          const rightDate =
            normalizeDate(rightData.updatedAt) ??
            normalizeDate(rightData.createdAt) ??
            new Date(0);
          return rightDate.getTime() - leftDate.getTime();
        });
        const selectedSnapshot = sortedDocs[0];
        const selectedData = selectedSnapshot.data() as Record<string, unknown>;
        const normalizedQuestions = normalizeQuizQuestions(selectedData.questions);

        setQuizDocId(selectedSnapshot.id);
        setQuizTitle(firstString(selectedData.title) ?? "");
        setQuizTitleError("");
        setQuizQuestions(
          normalizedQuestions.length > 0 ? normalizedQuestions : [createEmptyQuizQuestion([])]
        );
        setCurrentQuizQuestionIndex(0);
        setQuizErrors({});
        setQuizValidationMessage(null);
        setQuizError(null);
        setQuizLoading(false);
      },
      (snapshotError) => {
        console.error("Failed to load quiz", snapshotError);
        setQuizLoading(false);
        setQuizError("Unable to load quiz.");
      }
    );

    return () => unsubscribe();
  }, [id, isHostUser, detail?.id, detail?.visibilityType, detail?.quiz?.title, detail?.quiz?.questions.length]);

  useEffect(() => {
    if (!showQuizEditor) return;
    quizSectionRef.current?.scrollIntoView({ behavior: eventScrollBehavior(), block: "start" });
  }, [showQuizEditor]);

  useEffect(() => {
    setShowQuizEditor(false);
  }, [detail?.id]);

  const savedCountdownTimeMs = (detail?.eventTargetTime ?? detail?.startDateTime)?.getTime();
  const savedTailgateStartMs = detail?.startDateTime?.getTime();
  useEffect(() => {
    if (savedCountdownTimeMs === undefined) return;
    setEventStartInput(toTimeInput(new Date(savedCountdownTimeMs), detail?.timeZone));
  }, [savedCountdownTimeMs, detail?.timeZone]);

  useEffect(() => {
    if (savedTailgateStartMs === undefined) return;
    const timeValue = toTimeInput(new Date(savedTailgateStartMs), detail?.timeZone);
    setTimelineDraft((previous) => {
      if (editingTimelineId || previous.title.trim() || previous.description.trim()) return previous;
      return { ...previous, startTime: timeValue };
    });
  }, [savedTailgateStartMs, detail?.timeZone, editingTimelineId]);

  const status = useMemo(() => (detail ? resolveStatus(detail) : null), [detail]);
  const isEventHost = useMemo(() => {
    if (!detail || !user?.uid) return false;
    return detail.hostId === user.uid;
  }, [detail, user?.uid]);
  const eventStartForCancellation = detail?.startDateTime ?? null;
  const hasEventStarted =
    eventStartForCancellation instanceof Date &&
    eventStartForCancellation.getTime() <= Date.now();
  const sendHostTextToAttendees = useMemo(() => {
    if (!firebaseApp) return null;
    return httpsCallable<HostTextToAttendeesInput, HostTextToAttendeesResponse>(
      getFunctions(firebaseApp),
      "sendHostTextToAttendees"
    );
  }, []);
  const contactEventHost = useMemo(() => {
    if (!firebaseApp) return null;
    return httpsCallable<ContactEventHostInput, ContactEventHostResponse>(
      getFunctions(firebaseApp),
      "contactEventHost"
    );
  }, []);
  const addTailgateCoHost = useMemo(() => {
    if (!firebaseFunctions) return null;
    return httpsCallable(firebaseFunctions, "addTailgateCoHost");
  }, []);
  const removeTailgateCoHost = useMemo(() => {
    if (!firebaseFunctions) return null;
    return httpsCallable(firebaseFunctions, "removeTailgateCoHost");
  }, []);

  const buildInlineEditDraft = (value: TailgateDetail): InlineEditDraft => {
    const start = value.startDateTime ?? new Date();
    const end =
      value.endDateTime && value.endDateTime.getTime() > start.getTime()
        ? value.endDateTime
        : new Date(start.getTime() + 3 * 60 * 60 * 1000);
    return {
      eventName: value.eventName,
      description: value.description ?? "",
      eventDate: toDateInput(start, value.timeZone),
      eventStartTime: toTimeInput(start, value.timeZone),
      eventEndDate: toDateInput(end, value.timeZone),
      eventEndTime: toTimeInput(end, value.timeZone),
      locationSummary:
        value.locationSummary ??
        resolveLocationString(value.locationRaw) ??
        "",
      ticketPrice:
        value.visibilityType === "open_paid" && typeof value.ticketPriceCents === "number"
          ? (value.ticketPriceCents / 100).toFixed(2)
          : "",
      capacity:
        typeof value.capacity === "number" && value.capacity > 0
          ? String(value.capacity)
          : ""
    };
  };

  const buildInlineEditTicketTypeDrafts = (value: TailgateDetail): InlineEditTicketTypeDraft[] => {
    if (value.visibilityType !== "open_paid") {
      return [];
    }

    return value.ticketTypes.slice(0, MAX_TICKET_TYPES).map((ticketType) => ({
      id: ticketType.id || createInviteIdentifier(),
      name: ticketType.name,
      description: ticketType.description ?? "",
      price:
        typeof ticketType.priceCents === "number" && Number.isFinite(ticketType.priceCents)
          ? formatPriceInput(ticketType.priceCents)
          : "",
      quantityAvailable:
        typeof ticketType.quantityAvailable === "number" && ticketType.quantityAvailable > 0
          ? String(ticketType.quantityAvailable)
          : "",
      currency: ticketType.currency || value.currency || "USD",
      createdAt: ticketType.createdAt,
      updatedAt: ticketType.updatedAt,
      isRemoved: false,
      wasExisting: true
    }));
  };

  useEffect(() => {
    if (!detail || isInlineEditing) return;
    setInlineEditDraft(buildInlineEditDraft(detail));
    setInlineEditTicketTypes(buildInlineEditTicketTypeDrafts(detail));
  }, [detail, isInlineEditing]);

  useEffect(() => {
    if (!inlineEditSuccess) return;
    const timer = setTimeout(() => setInlineEditSuccess(null), 4000);
    return () => clearTimeout(timer);
  }, [inlineEditSuccess]);

  useEffect(() => {
    setGuestInviteDraft({
      name: "",
      phone: "",
      email: ""
    });
    setGuestSearchQuery("");
    setRsvpPendingChoice(null);
    setRsvpError(null);
    setRsvpSuccess(null);
    setGuestInviteError(null);
    setGuestInviteSuccess(null);
  }, [detail?.id]);

  useEffect(() => {
    if (!guestInviteSuccess) return;
    const timer = setTimeout(() => setGuestInviteSuccess(null), 3000);
    return () => clearTimeout(timer);
  }, [guestInviteSuccess]);

  useEffect(() => {
    if (!rsvpSuccess) return;
    const timer = setTimeout(() => setRsvpSuccess(null), 3500);
    return () => clearTimeout(timer);
  }, [rsvpSuccess]);

  useEffect(() => {
    setIsHostBroadcastComposerOpen(false);
    setHostBroadcastMessage("");
    setHostBroadcastSending(false);
    setHostBroadcastFeedback(null);
    setCoHostPhoneDraft("");
    setCoHostFeedback(null);
    setCoHostMutation(null);
    setCoHostProfiles({});
    setIsCancelTailgateModalOpen(false);
    setCancelTailgateSubmitting(false);
    setCancelTailgateFeedback(null);
  }, [detail?.id]);

  useEffect(() => {
    if (!detail || detail.id !== id || !db || !isHostUser) {
      setCoHostProfiles({});
      return;
    }
    const firestore = db;

    const coHostIds = detail.coHostIds.filter((value) => value !== detail.hostId);
    if (coHostIds.length === 0) {
      setCoHostProfiles({});
      return;
    }

    let cancelled = false;
    const loadProfiles = async () => {
      try {
        const entries = await Promise.all(
          coHostIds.map(async (uid) => {
            try {
              const snapshot = await getDoc(doc(firestore, "users", uid));
              const data = snapshot.exists() ? (snapshot.data() as Record<string, unknown>) : {};
              return [
                uid,
                {
                  userId: uid,
                  displayName:
                    firstString(data.displayName, data.fullName, data.name) ?? "Co-host",
                  phone: firstString(data.phoneNumber, data.phone) ?? null
                } satisfies CoHostProfile
              ] as const;
            } catch (error) {
              console.error("Failed loading co-host profile", uid, error);
              return [
                uid,
                {
                  userId: uid,
                  displayName: "Co-host",
                  phone: null
                } satisfies CoHostProfile
              ] as const;
            }
          })
        );
        if (!cancelled) {
          setCoHostProfiles(Object.fromEntries(entries));
        }
      } catch (error) {
        console.error("Failed loading co-host profiles", error);
        if (!cancelled) {
          setCoHostProfiles({});
        }
      }
    };

    void loadProfiles();
    return () => {
      cancelled = true;
    };
  }, [detail, id, isHostUser]);

  useEffect(() => {
    if (status !== "cancelled") return;
    setIsCancelTailgateModalOpen(false);
  }, [status]);

  useEffect(() => {
    setTicketQuantity(1);
    setCheckoutError(null);
  }, [detail?.id]);

  const analyticsTailgateId = detail?.id;
  const analyticsTailgateHostId = detail?.hostId;
  const analyticsTailgateVisibility = detail?.visibilityType;

  useEffect(() => {
    if (!analyticsTailgateId || analyticsTailgateVisibility !== "open_paid") return;
    trackPaidTailgateEvent("paid_tailgate_view", {
      tailgateId: analyticsTailgateId,
      hostId: analyticsTailgateHostId,
      dedupeKey: `view:${analyticsTailgateId}`
    });
  }, [analyticsTailgateHostId, analyticsTailgateId, analyticsTailgateVisibility]);

  useEffect(() => {
    if (!detail || detail.visibilityType !== "open_paid" || detail.ticketTypes.length === 0) {
      setSelectedTicketTypeId(null);
      return;
    }

    const availableTicketTypes = detail.ticketTypes.filter((ticketType) => {
      const quantityAvailable =
        typeof ticketType.quantityAvailable === "number" && ticketType.quantityAvailable > 0
          ? ticketType.quantityAvailable
          : null;
      if (quantityAvailable === null) {
        return true;
      }

      const soldCount = detail.ticketTypeConfirmedSoldCount[ticketType.id] ?? 0;
      return Math.max(0, quantityAvailable - soldCount) > 0;
    });

    setSelectedTicketTypeId((current) => {
      if (current && availableTicketTypes.some((ticketType) => ticketType.id === current)) {
        return current;
      }
      if (availableTicketTypes.length > 0) {
        return availableTicketTypes[0]?.id ?? null;
      }
      return detail.ticketTypes[0]?.id ?? null;
    });
  }, [detail]);

  useEffect(() => {
    if (!detail || detail.visibilityType !== "open_paid" || isHostUser) {
      setHasConfirmedTicket(true);
      setTicketCheckState("confirmed");
      setConfirmedTicketCount(0);
      setConfirmedTicketCountByType({});
      return;
    }
    if (!user?.uid || !db) {
      setHasConfirmedTicket(false);
      setTicketCheckState("missing");
      setConfirmedTicketCount(0);
      setConfirmedTicketCountByType({});
      return;
    }

    const eventTicketTypes = detail.ticketTypes ?? [];
    setTicketCheckState("loading");
    let newTicketCount = 0;
    let legacyConfirmedCount = 0;
    let newTicketCountByType: Record<string, number> = {};
    let legacyConfirmedCountByType: Record<string, number> = {};
    let hasNewSnapshot = false;
    let hasLegacySnapshot = false;

    const applyTicketState = () => {
      if (!hasNewSnapshot || !hasLegacySnapshot) {
        return;
      }

      const useNewModel = newTicketCount > 0;
      if (useNewModel) {
        setHasConfirmedTicket(true);
        setTicketCheckState("confirmed");
        setConfirmedTicketCount(newTicketCount);
        setConfirmedTicketCountByType(newTicketCountByType);
        return;
      }

      if (legacyConfirmedCount > 0) {
        setHasConfirmedTicket(true);
        setTicketCheckState("confirmed");
        setConfirmedTicketCount(legacyConfirmedCount);
        setConfirmedTicketCountByType(legacyConfirmedCountByType);
        return;
      }
      setHasConfirmedTicket(false);
      setTicketCheckState("missing");
      setConfirmedTicketCount(0);
      setConfirmedTicketCountByType({});
    };

    const newTicketsQuery = query(
      collection(db, "tickets"),
      where("tailgateId", "==", detail.id),
      where("attendeeUserId", "==", user.uid)
    );
    const legacyTicketsQuery = query(
      collection(db, "tailgateTickets"),
      where("tailgateId", "==", detail.id),
      where("userId", "==", user.uid)
    );

    const unsubscribeNew = onSnapshot(
      newTicketsQuery,
      (snapshot) => {
        newTicketCount = 0;
        newTicketCountByType = {};

        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as Record<string, unknown>;
          const ticketStatus = normalizeTicketLifecycleStatus(data.status);
          if (!isConfirmedPaidTicketStatus(ticketStatus)) {
            return;
          }

          const quantity = resolveTicketRecordQuantity(data);
          const ticketTypeId = resolveEventTicketTypeIdFromRecord(data, eventTicketTypes);
          newTicketCount += quantity;
          if (ticketTypeId) {
            newTicketCountByType[ticketTypeId] =
              (newTicketCountByType[ticketTypeId] ?? 0) + quantity;
          }
        });
        hasNewSnapshot = true;
        applyTicketState();
      },
      (snapshotError) => {
        console.error("Ticket lookup failed", snapshotError);
        hasNewSnapshot = true;
        newTicketCount = 0;
        newTicketCountByType = {};
        applyTicketState();
      }
    );
    const unsubscribeLegacy = onSnapshot(
      legacyTicketsQuery,
      (snapshot) => {
        legacyConfirmedCount = 0;
        legacyConfirmedCountByType = {};

        snapshot.forEach((docSnap) => {
          const data = (docSnap.data() ?? {}) as Record<string, unknown>;
          if (data.status !== "confirmed") {
            return;
          }

          const quantity = resolveTicketRecordQuantity(data);
          const ticketTypeId = resolveEventTicketTypeIdFromRecord(data, eventTicketTypes);
          legacyConfirmedCount += quantity;
          if (ticketTypeId) {
            legacyConfirmedCountByType[ticketTypeId] =
              (legacyConfirmedCountByType[ticketTypeId] ?? 0) + quantity;
          }
        });
        hasLegacySnapshot = true;
        applyTicketState();
      },
      (snapshotError) => {
        console.error("Legacy ticket lookup failed", snapshotError);
        hasLegacySnapshot = true;
        legacyConfirmedCount = 0;
        legacyConfirmedCountByType = {};
        applyTicketState();
      }
    );

    return () => {
      unsubscribeNew();
      unsubscribeLegacy();
    };
  }, [detail, isHostUser, user?.uid]);



  useEffect(() => {
    if (!detail || !db || !isHostUser || detail.visibilityType !== "open_paid") {
      setLiveCheckedInCount(null);
      return;
    }

    let hasNewSnapshot = false;
    let hasLegacySnapshot = false;
    let newCheckedInTotal = 0;
    let legacyCheckedInTotal = 0;

    const applyCheckedInTotal = () => {
      if (!hasNewSnapshot || !hasLegacySnapshot) return;
      const useNewModel = newCheckedInTotal > 0;
      setLiveCheckedInCount(useNewModel ? newCheckedInTotal : legacyCheckedInTotal);
    };

    const newTicketsQuery = query(
      collection(db, "tickets"),
      where("tailgateId", "==", detail.id),
      where("status", "==", "checked_in")
    );
    const legacyTicketsQuery = query(
      collection(db, "tailgateTickets"),
      where("tailgateId", "==", detail.id),
      where("status", "==", "confirmed")
    );

    const unsubscribeNew = onSnapshot(
      newTicketsQuery,
      (snapshot) => {
        newCheckedInTotal = snapshot.docs.reduce((sum, docSnap) => {
          const data = docSnap.data() as Record<string, unknown>;
          const checkedInCount = coerceNumber(data.checkedInCount);
          if (typeof checkedInCount === "number" && checkedInCount > 0) {
            return sum + Math.floor(checkedInCount);
          }
          return sum + 1;
        }, 0);
        hasNewSnapshot = true;
        applyCheckedInTotal();
      },
      (snapshotError) => {
        console.error("Host checked-in count lookup failed (new model)", snapshotError);
        hasNewSnapshot = true;
        applyCheckedInTotal();
      }
    );
    const unsubscribeLegacy = onSnapshot(
      legacyTicketsQuery,
      (snapshot) => {
        legacyCheckedInTotal = snapshot.docs.reduce((sum, docSnap) => {
          const data = docSnap.data() as Record<string, unknown>;
          const checkedInCount = coerceNumber(data.checkedInCount);
          if (typeof checkedInCount === "number" && checkedInCount > 0) {
            return sum + Math.floor(checkedInCount);
          }
          return sum;
        }, 0);
        hasLegacySnapshot = true;
        applyCheckedInTotal();
      },
      (snapshotError) => {
        console.error("Host checked-in count lookup failed (legacy model)", snapshotError);
        hasLegacySnapshot = true;
        applyCheckedInTotal();
      }
    );

    return () => {
      unsubscribeNew();
      unsubscribeLegacy();
    };
  }, [detail, isHostUser]);

  const exactPinCoords = resolveExactPinCoords(detail?.locationRaw);
  const hasExactPin = Boolean(exactPinCoords);
  const resolvedLocationText =
    resolveLocationString(detail?.locationRaw) ?? detail?.locationSummary;
  const displayLocationLabel =
    resolvedLocationText && !isCoordinateString(resolvedLocationText)
      ? resolvedLocationText
      : undefined;
  const generalLocationQuery =
    displayLocationLabel ??
    (resolvedLocationText && !isCoordinateString(resolvedLocationText)
      ? resolvedLocationText
      : undefined);
  const mapCoords = exactPinCoords;
  const locationLabel =
    displayLocationLabel ??
    (hasExactPin
      ? "Pin dropped. Tap map below to navigate."
      : "Location not set");
  const meetUpSubtitle =
    displayLocationLabel ??
    (hasExactPin
      ? "Pin dropped. Tap map below to navigate."
      : generalLocationQuery
      ? "Venue selected. Host can drop the exact in-lot pin later."
      : "Location coming soon.");
  const locationFallbackNote =
    displayLocationLabel ?? resolvedLocationText ?? "Location not set";
  const locationDirectionQuery = mapCoords
    ? `${mapCoords.lat},${mapCoords.lng}`
    : generalLocationQuery ?? "";
  const canOpenMaps = locationDirectionQuery.trim().length > 0;
  const coverImageUrls = rawCoverImageUrls;
  const safeCoverIndex =
    coverImageUrls.length > 0
      ? Math.min(activeCoverIndex, coverImageUrls.length - 1)
      : 0;
  const activeCoverImageRaw =
    coverImageUrls[safeCoverIndex] ?? coverImageUrls[0] ?? null;
  const activeCoverImageUrl = activeCoverImageRaw
    ? getDisplayCoverImageUrl(activeCoverImageRaw)
    : null;
  const hasMultipleCoverImages = coverImageUrls.length > 1;
  const activeCoverImageErrorUrl = activeCoverImageRaw
    ? coverImageLoadErrorsByRaw[activeCoverImageRaw] ??
      coverImageLoadErrorsByRaw[activeCoverImageRaw.trim()] ??
      null
    : null;
  const activeCoverImageLoadingKey =
    activeCoverImageRaw && activeCoverImageUrl
      ? `${activeCoverImageRaw}:${activeCoverImageUrl}`
      : null;
  const activeCoverImageLoaded = activeCoverImageLoadingKey
    ? Boolean(loadedCoverImagesByKey[activeCoverImageLoadingKey])
    : false;
  const isRecoveringActiveCoverImage = activeCoverImageRaw
    ? Boolean(
        recoveringCoverImageByRaw[activeCoverImageRaw] ??
          recoveringCoverImageByRaw[activeCoverImageRaw.trim()]
      )
    : false;
  const hasActiveCoverImageLoadError = Boolean(activeCoverImageErrorUrl);
  const showActiveCoverImageLoading =
    Boolean(activeCoverImageUrl) &&
    !activeCoverImageLoaded &&
    (!hasActiveCoverImageLoadError || isRecoveringActiveCoverImage);
  const mapUrl = canOpenMaps ? buildMapEmbedUrl(locationDirectionQuery, MAPS_API_KEY) : null;
  const checkoutResult = useMemo(() => {
    const params = new URLSearchParams(location.search);
    const value = params.get("checkout");
    return value === "success" || value === "cancel" ? value : null;
  }, [location.search]);
  const checkoutPurchaseId = useMemo(() => {
    const routerParams = new URLSearchParams(location.search);
    const routerValue = routerParams.get("purchaseId");
    if (typeof routerValue === "string" && routerValue.trim().length > 0) {
      return routerValue.trim();
    }
    const browserValue = new URLSearchParams(window.location.search).get("purchaseId");
    return typeof browserValue === "string" && browserValue.trim().length > 0
      ? browserValue.trim()
      : null;
  }, [location.search]);
  const isEmbeddedMapPanel = useMemo(() => {
    const params = new URLSearchParams(location.search);
    return params.get("embed") === "discover-map";
  }, [location.search]);

  useEffect(() => {
    if (checkoutResult !== "success" || !checkoutPurchaseId || !db || !user?.uid) {
      setCheckoutPurchaseStatus(null);
      setCheckoutPurchaseLoading(false);
      return;
    }

    setCheckoutPurchaseLoading(true);
    const purchaseRef = doc(db, "ticketPurchases", checkoutPurchaseId);
    const unsubscribe = onSnapshot(
      purchaseRef,
      (snapshot) => {
        const nextStatus = snapshot.exists()
          ? ((snapshot.data()?.status as CheckoutPurchaseStatus | undefined) ?? "checkout_created")
          : "checkout_created";
        setCheckoutPurchaseStatus(nextStatus);
        setCheckoutPurchaseLoading(false);
      },
      (snapshotError) => {
        console.error("Failed to watch checkout purchase status", snapshotError);
        setCheckoutPurchaseStatus(null);
        setCheckoutPurchaseLoading(false);
      }
    );

    return () => unsubscribe();
  }, [checkoutPurchaseId, checkoutResult, user?.uid]);

  useEffect(() => {
    if (
      checkoutPurchaseStatus !== "confirmed" ||
      !checkoutPurchaseId ||
      !detail ||
      detail.visibilityType !== "open_paid"
    ) {
      return;
    }
    trackPaidTailgateEvent("purchase_completed", {
      tailgateId: detail.id,
      hostId: detail.hostId,
      purchaseId: checkoutPurchaseId,
      dedupeKey: `purchase:${checkoutPurchaseId}`
    });
  }, [checkoutPurchaseId, checkoutPurchaseStatus, detail]);

  const attendeeCounts = useMemo(() => {
    if (!detail) {
      return {
        all: 0,
        going: 0,
        pending: 0,
        notGoing: 0,
        nonHost: 0,
        anonymousPlusGoing: 0,
        totalHeadcount: 0,
        goingHeadcount: 0
      };
    }
    const all = detail.attendees;
    const nonHost = all.filter((attendee) => attendee.status !== "Host");
    const going = nonHost.filter((attendee) => attendee.status === "Attending");
    const anonymousPlusGoing = going.reduce(
      (sum, attendee) => sum + resolveAnonymousPlusGuests(attendee),
      0
    );
    return {
      all: all.length,
      nonHost: nonHost.length,
      going: going.length,
      pending: nonHost.filter((attendee) => attendee.status === "Pending").length,
      notGoing: nonHost.filter((attendee) => attendee.status === "Not Attending").length,
      anonymousPlusGoing,
      totalHeadcount: nonHost.length + anonymousPlusGoing,
      goingHeadcount: going.length + anonymousPlusGoing
    };
  }, [detail]);
  const deferredGuestSearchQuery = useDeferredValue(guestSearchQuery.trim().toLowerCase());

  const filteredAttendees = useMemo(() => {
    if (!detail) return [];
    return detail.attendees.filter((attendee) => {
      if (attendeeFilter === "All") return attendee.status !== "Host";
      if (attendeeFilter === "Going") return attendee.status === "Attending";
      if (attendeeFilter === "Pending") return attendee.status === "Pending";
      if (attendeeFilter === "Not Going") return attendee.status === "Not Attending";
      return true;
    });
  }, [attendeeFilter, detail]);
  const visibleAttendees = useMemo(() => {
    if (!deferredGuestSearchQuery) return filteredAttendees;
    return filteredAttendees.filter((attendee) => {
      const haystack = [attendee.name, attendee.email, attendee.phone]
        .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
        .join(" ")
        .toLowerCase();
      return haystack.includes(deferredGuestSearchQuery);
    });
  }, [deferredGuestSearchQuery, filteredAttendees]);
  const attendeeSummaryLabel = `${attendeeCounts.totalHeadcount} guest${
    attendeeCounts.totalHeadcount === 1 ? "" : "s"
  } · ${attendeeCounts.goingHeadcount} going · ${attendeeCounts.pending} pending`;
  const inviteQueryGuestId = useMemo(() => {
    const params = new URLSearchParams(location.search);
    const value = params.get("guestId");
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
  }, [location.search]);
  const inviteQueryToken = useMemo(() => {
    const params = new URLSearchParams(location.search);
    const value = params.get("token");
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
  }, [location.search]);
  const rsvpAttendee = useMemo(() => {
    if (!detail) return null;
    if (inviteQueryGuestId) {
      const inviteMatch =
        detail.attendees.find((attendee) => attendee.id === inviteQueryGuestId) ?? null;
      if (!inviteMatch) {
        return null;
      }
      if (inviteQueryToken && inviteMatch.token !== inviteQueryToken) {
        return null;
      }
      return inviteMatch;
    }
    if (!user?.uid) return null;
    return detail.attendees.find((attendee) => attendee.userId === user.uid) ?? null;
  }, [detail, inviteQueryGuestId, inviteQueryToken, user?.uid]);
  const loggedInInviteAttendee = useMemo(() => {
    if (!detail || !user?.uid) return null;
    return (
      detail.attendees.find(
        (attendee) =>
          attendee.userId === user.uid && attendee.isAdditionalGuestInvite !== true
      ) ?? null
    );
  }, [detail, user?.uid]);
  const openFreeCurrentAttendee = useMemo(() => {
    if (!detail || detail.visibilityType !== "open_free" || !user?.uid) return null;
    return (
      detail.attendees.find(
        (attendee) =>
          attendee.userId === user.uid && attendee.isAdditionalGuestInvite !== true
      ) ?? null
    );
  }, [detail, user?.uid]);
  const userRsvpStatus: AttendeeStatus = rsvpAttendee?.status ?? "Pending";
  const plusGuestLimit = useMemo(() => {
    const configured = detail?.maxAdditionalGuestsPerInvite ?? 0;
    if (typeof configured === "number" && Number.isFinite(configured) && configured > 0) {
      return Math.min(Math.floor(configured), DEFAULT_PLUS_LIMIT);
    }
    return DEFAULT_PLUS_LIMIT;
  }, [detail?.maxAdditionalGuestsPerInvite]);
  const plusGuestsEnabled =
    detail?.visibilityType === "private" &&
    detail?.allowGuestPlusOnInvite === true &&
    rsvpDraftChoice === "Attending";
  const canAddContactGuest = plusGuestsEnabled && invitePlusGuests.length < plusGuestLimit;
  const canRespondToInviteViaLink = Boolean(rsvpAttendee && inviteQueryGuestId && inviteQueryToken);
  const canContactHost = Boolean(
    detail &&
      user?.uid &&
      !isHostUser &&
      (detail.visibilityType === "open_free" ||
        detail.visibilityType === "open_paid" ||
        Boolean(loggedInInviteAttendee))
  );
  const isOpenFreeUserGoing =
    normalizeStatus(openFreeCurrentAttendee?.status) === "Attending";
  const openFreeBringLabel =
    openFreePartySize === 1 ? "Just me" : `${openFreePartySize} people total`;
  const hostDisplayName = detail?.hostName?.trim() || "Host";
  const publicHostDisplayName = hostDisplayName;
  const contactHostCharacterCount = contactHostMessage.length;
  const canSendContactHost =
    canContactHost &&
    contactHostMessage.trim().length >= 10 &&
    contactHostCharacterCount <= MAX_CONTACT_HOST_MESSAGE_LENGTH &&
    !contactHostSending;
  const rsvpStatusMeta = useMemo(() => {
    if (userRsvpStatus === "Attending") {
      return {
        label: "Going",
        description: "You are in. The host sees you as attending.",
        className: "tailgate-details-rsvp-status-going"
      };
    }
    if (userRsvpStatus === "Not Attending") {
      return {
        label: "Not Going",
        description: "You are marked as not attending.",
        className: "tailgate-details-rsvp-status-not-going"
      };
    }
    return {
      label: "Pending",
      description: "Choose an option so the host can plan accurately.",
      className: "tailgate-details-rsvp-status-pending"
    };
  }, [userRsvpStatus]);

  useEffect(() => {
    setRsvpDraftChoice(normalizeInviteRsvpChoice(rsvpAttendee?.status));
  }, [rsvpAttendee?.status]);

  useEffect(() => {
    if (!rsvpAttendee) {
      setInviteGuestCount("0");
      setInvitePlusGuests([]);
      return;
    }

    const inviterGuestId = rsvpAttendee.id;
    if (!inviterGuestId || !detail) {
      setInvitePlusGuests([]);
      setInviteGuestCount(String(resolveAnonymousPlusGuests(rsvpAttendee)));
      return;
    }

    const existingPlusGuests = detail.attendees
      .filter(
        (attendee) =>
          attendee.isAdditionalGuestInvite === true &&
          attendee.invitedByGuestId === inviterGuestId
      )
      .map((attendee, index) => ({
        id: `${attendee.id || "existing"}-${index}`,
        attendeeId: attendee.id,
        name: attendee.name.trim(),
        phone: attendee.phone ?? ""
      }));

    const anonymousOnlyCount = resolveAnonymousPlusGuests(rsvpAttendee);
    setInvitePlusGuests(existingPlusGuests);
    setInviteGuestCount(String(anonymousOnlyCount + existingPlusGuests.length));
  }, [detail, rsvpAttendee]);

  useEffect(() => {
    if (!detail || detail.visibilityType !== "open_free") {
      setOpenFreePartySize(1);
      return;
    }
    const attendeePartySize =
      openFreeCurrentAttendee && normalizeStatus(openFreeCurrentAttendee.status) === "Attending"
        ? 1 + resolveAnonymousPlusGuests(openFreeCurrentAttendee)
        : 1;
    setOpenFreePartySize(clampOpenFreePartySize(attendeePartySize));
  }, [detail, openFreeCurrentAttendee]);

  const expectationChips = useMemo(() => {
    if (!detail?.expectations) return [];
    return (Object.keys(expectationChipMap) as ExpectationKey[])
      .filter((key) => detail.expectations?.[key])
      .map((key) => expectationChipMap[key]);
  }, [detail?.expectations]);

  const eventTicketTypes = detail?.ticketTypes ?? [];
  const ticketPricingSummary = summarizeTicketPricing(eventTicketTypes, detail?.ticketPriceCents);
  const hasMultipleTicketTypes = eventTicketTypes.length > 1;
  const selectedTicketType =
    eventTicketTypes.find((ticketType) => ticketType.id === selectedTicketTypeId) ??
    eventTicketTypes[0] ??
    null;
  const selectedTicketPriceCents = selectedTicketType?.priceCents ?? detail?.ticketPriceCents ?? 0;
  const lowestTicketPriceCents =
    resolveLowestTicketTypePriceCents(eventTicketTypes) ?? detail?.ticketPriceCents ?? 0;
  const selectedTicketTypeCapacity =
    typeof selectedTicketType?.quantityAvailable === "number" &&
    selectedTicketType.quantityAvailable > 0
      ? selectedTicketType.quantityAvailable
      : null;
  const ticketPriceCents = detail?.ticketPriceCents ?? 0;
  const isPaidTailgate = detail?.visibilityType === "open_paid";
  const detailTicketTypeConfirmedSoldCount = detail?.ticketTypeConfirmedSoldCount ?? {};
  const quantitySoldByTicketType = Object.fromEntries(
    Array.from(
      new Set([
        ...Object.keys(detailTicketTypeConfirmedSoldCount),
        ...Object.keys(confirmedTicketCountByType)
      ])
    ).map((ticketTypeId) => [
      ticketTypeId,
      Math.max(
        detailTicketTypeConfirmedSoldCount[ticketTypeId] ?? 0,
        confirmedTicketCountByType[ticketTypeId] ?? 0
      )
    ])
  );
  const ticketsSoldFromTypes = Object.values(quantitySoldByTicketType).reduce(
    (sum, count) => sum + count,
    0
  );
  const ticketsSold = Math.max(
    ticketsSoldFromTypes,
    detail?.ticketsSold ?? attendeeCounts.going
  );
  const selectedTicketTypeSoldCount =
    selectedTicketType ? quantitySoldByTicketType[selectedTicketType.id] ?? 0 : 0;
  const selectedTicketTypeRemaining =
    selectedTicketTypeCapacity !== null
      ? Math.max(0, selectedTicketTypeCapacity - selectedTicketTypeSoldCount)
      : null;
  const checkedInCountForHost = liveCheckedInCount ?? detail?.checkedInCount;
  const payout = estimateHostPayout({
    ticketsSold,
    ticketPriceCents,
    grossRevenueCents: detail?.grossRevenueCents,
    purchaseCount: detail?.purchaseCount,
    platformFeeCents: detail?.platformFeeRevenueCents
  });
  const capacity =
    typeof detail?.capacity === "number" && detail.capacity > 0
      ? detail.capacity
      : null;
  const confirmedPaidCount =
    detail?.visibilityType === "open_paid" ? Math.max(0, Math.round(ticketsSold)) : 0;
  const capacityRemaining =
    capacity !== null ? Math.max(0, capacity - confirmedPaidCount) : null;
  const isSoldOut = capacityRemaining !== null && capacityRemaining <= 0;
  const isSelectedTicketTypeSoldOut =
    selectedTicketTypeRemaining !== null && selectedTicketTypeRemaining <= 0;
  const isTicketSalesClosed =
    detail?.visibilityType === "open_paid" &&
    detail.ticketSalesCloseAt instanceof Date &&
    detail.ticketSalesCloseAt.getTime() <= Date.now();
  const ticketQuantityLimitCandidates = [capacityRemaining, selectedTicketTypeRemaining].filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0
  );
  const maxSelectableQuantity =
    isSoldOut || isSelectedTicketTypeSoldOut
      ? 1
      : ticketQuantityLimitCandidates.length > 0
      ? Math.max(1, Math.min(...ticketQuantityLimitCandidates))
      : Number.POSITIVE_INFINITY;
  const showTicketPurchase =
    detail?.visibilityType === "open_paid" &&
    !isHostUser &&
    status !== "cancelled";
  const canPurchaseTickets =
    showTicketPurchase &&
    Boolean(selectedTicketType) &&
    Boolean(user) &&
    (ticketCheckState === "missing" || ticketCheckState === "confirmed") &&
    !isSoldOut &&
    !isSelectedTicketTypeSoldOut &&
    !isTicketSalesClosed;
  const totalTicketCents =
    typeof selectedTicketPriceCents === "number"
      ? selectedTicketPriceCents * ticketQuantity
      : null;
  const ticketTotalLabel =
    typeof totalTicketCents === "number"
      ? formatCurrencyFromCents(totalTicketCents)
      : null;
  const eventSizeBaseCount =
    detail?.visibilityType === "open_paid" ? confirmedPaidCount : attendeeCounts.goingHeadcount;
  const eventSizeTag = detail
    ? detail.visibilityType === "open_free" || detail.visibilityType === "open_paid"
      ? getOpenEventSizeLabel(detail.capacity)
      : getTailgateCrowdTag(eventSizeBaseCount)
    : "Large";
  const eventSizeSummary = detail
    ? buildEventSizeSummary({
        visibilityType: detail.visibilityType,
        confirmedCount: eventSizeBaseCount,
        capacity: detail.capacity,
        ticketPriceCents: lowestTicketPriceCents,
        ticketTypes: eventTicketTypes
      })
    : null;
  const purchaseCtaLabel = isSoldOut
    ? "Sold out"
    : isSelectedTicketTypeSoldOut
    ? "Choose another ticket type"
    : hasConfirmedTicket
    ? "Buy more tickets"
    : "Buy tickets";
  const ticketStatusMessage =
    !selectedTicketType && showTicketPurchase
      ? "Ticket options are not configured for this event yet."
      : isSoldOut
      ? "This tailgate is sold out."
      : isSelectedTicketTypeSoldOut
      ? "This ticket type is sold out. Choose another option to continue."
      : isTicketSalesClosed
      ? "Ticket sales are closed for this event."
      : !user && showTicketPurchase
      ? "Sign in to purchase tickets."
      : ticketCheckState === "loading"
      ? "Checking your ticket status..."
      : ticketCheckState === "confirmed"
      ? hasConfirmedTicket && confirmedTicketCount > 0
        ? `You already have ${confirmedTicketCount} ticket${confirmedTicketCount === 1 ? "" : "s"}.`
        : "Your tickets are confirmed."
      : "Continue to checkout to purchase tickets.";
  const ticketInfoLabel =
    formatTicketPricingLabel(ticketPricingSummary, hasMultipleTicketTypes ? "from" : "single") ??
    `${formatCurrencyFromCents(selectedTicketPriceCents)} per person`;
  const ticketInfoMeta = hasMultipleTicketTypes
    ? `${eventTicketTypes.length} ticket types`
    : detail?.capacity
    ? `${detail.capacity} max tickets`
    : null;
  const selectedTicketTypeUrgency = formatTicketTypeAvailabilityMessage(
    selectedTicketTypeRemaining
  );
  const selectedTicketTypeAvailabilityMessage =
    selectedTicketType && selectedTicketTypeUrgency
      ? `${selectedTicketType.name}: ${selectedTicketTypeUrgency}`
      : null;
  const ticketTypeSelectOptions = eventTicketTypes.map((ticketType) => {
    const ticketTypeRemaining =
      typeof ticketType.quantityAvailable === "number" && ticketType.quantityAvailable > 0
        ? Math.max(0, ticketType.quantityAvailable - (quantitySoldByTicketType[ticketType.id] ?? 0))
        : null;
    return {
      id: ticketType.id,
      name: ticketType.name,
      description: ticketType.description,
      priceLabel: formatCurrencyFromCents(ticketType.priceCents),
      availabilityLabel: formatTicketTypeAvailabilityMessage(ticketTypeRemaining),
      disabled: ticketTypeRemaining !== null && ticketTypeRemaining <= 0
    } satisfies TicketTypeSelectOption;
  });
  const checkoutAlertTitle = checkoutError
    ? checkoutError.toLowerCase().includes("left") || checkoutError.toLowerCase().includes("sold out")
      ? "Availability updated"
      : "Checkout issue"
    : null;
  const timelineBaseEventTime = detail?.startDateTime ?? null;
  const timelineCountdownTarget = detail?.eventTargetTime ?? detail?.startDateTime ?? null;
  const hasTimelineSteps = timelineSteps.length > 0;
  const timelineEnabledForEvent =
    detail?.timelineEnabled === true ||
    detail?.schedulePublished === true ||
    hasTimelineSteps;
  const canViewTimeline = detail
    ? isHostUser
      ? timelineEnabledForEvent
      : detail.schedulePublished === true && timelineEnabledForEvent
    : false;
  const timelinePublishLabel = detail?.schedulePublished
    ? "Schedule is visible to attendees."
    : "Schedule is hidden from attendees.";
  const canEditCancelledEvent = status !== "cancelled";
  const canOpenCheckIn = detail?.visibilityType === "open_paid" && status !== "cancelled";
  const showGuestRsvpSection =
    detail?.visibilityType === "private" && !isHostUser && status !== "cancelled";
  const showOpenFreeRsvpSection =
    detail?.visibilityType === "open_free" && !isHostUser && status !== "cancelled";
  const canShowWhosComingSection = detail?.visibilityType === "private";
  const canManageGuestInvites = isHostUser && detail?.visibilityType === "private";
  const canManageQuiz = isHostUser && detail?.visibilityType === "private";
  const hasSavedQuiz =
    (detail?.quiz?.questions.length ?? 0) > 0 || quizDocId !== null;
  const showQuizModule = canManageQuiz && (hasSavedQuiz || showQuizEditor);
  const currentQuizQuestion =
    quizQuestions[currentQuizQuestionIndex] ?? EMPTY_QUIZ_QUESTION_FALLBACK;
  const currentQuizErrors = quizErrors[currentQuizQuestionIndex] ?? {};
  const existingQuizQuestionCount = quizQuestions.filter(
    (question) => question.questionText.trim() !== ""
  ).length;
  const hostBroadcastCharacterCount = hostBroadcastMessage.length;
  const canSendHostBroadcast =
    isHostUser &&
    hostBroadcastMessage.trim().length > 0 &&
    hostBroadcastCharacterCount <= MAX_HOST_BROADCAST_MESSAGE_LENGTH &&
    !hostBroadcastSending &&
    Boolean(sendHostTextToAttendees);
  const canManageCoHosts =
    isEventHost &&
    (detail?.visibilityType === "open_paid" || detail?.visibilityType === "private") &&
    status !== "cancelled";
  const activeCoHostIds = detail?.coHostIds.filter((value) => value !== detail.hostId) ?? [];
  const pendingCoHostInvites = detail?.coHostInvites ?? [];
  useEffect(() => {
    setTicketQuantity((current) =>
      Math.max(1, Math.min(current, maxSelectableQuantity))
    );
  }, [maxSelectableQuantity]);

  useEffect(() => {
    if (status !== "cancelled") return;
    if (!isInlineEditing) return;
    setIsInlineEditing(false);
    setInlineEditError("Cancelled events can't be edited.");
  }, [isInlineEditing, status]);

  const activeInlineEditTicketTypes = useMemo(
    () => inlineEditTicketTypes.filter((ticketType) => !ticketType.isRemoved),
    [inlineEditTicketTypes]
  );
  const inlineEditCapacitySummary = useMemo(() => {
    if (activeInlineEditTicketTypes.length === 0) {
      return null;
    }

    const parsedCapacities = activeInlineEditTicketTypes.map((ticketType) =>
      parseCapacity(ticketType.quantityAvailable)
    );
    const allCapacitiesSet = parsedCapacities.every(
      (capacity): capacity is number => typeof capacity === "number"
    );

    if (!allCapacitiesSet) {
      return "Per-type capacity is optional. Leave any ticket type blank to keep the overall event cap open.";
    }

    const totalCapacity = parsedCapacities.reduce((sum, capacity) => sum + capacity, 0);
    return `Total event capacity will be ${totalCapacity} across ${activeInlineEditTicketTypes.length} ticket type${
      activeInlineEditTicketTypes.length === 1 ? "" : "s"
    }.`;
  }, [activeInlineEditTicketTypes]);

  const updateInlineEditTicketType = (
    ticketTypeId: string,
    patch: Partial<InlineEditTicketTypeDraft>
  ) => {
    setInlineEditTicketTypes((previous) =>
      previous.map((ticketType) =>
        ticketType.id === ticketTypeId
          ? {
              ...ticketType,
              ...patch
            }
          : ticketType
      )
    );
  };

  const addInlineEditTicketType = () => {
    setInlineEditTicketTypes((previous) => {
      const activeCount = previous.filter((ticketType) => !ticketType.isRemoved).length;
      if (activeCount >= MAX_TICKET_TYPES) {
        return previous;
      }

      const referencePrice =
        activeInlineEditTicketTypes[0]?.price ??
        (detail?.ticketPriceCents
          ? formatPriceInput(detail.ticketPriceCents)
          : formatPriceInput(MIN_INLINE_TICKET_PRICE_CENTS));

      return [
        ...previous,
        {
          id: createInviteIdentifier(),
          name: "",
          description: "",
          price: referencePrice,
          quantityAvailable: "",
          currency: detail?.currency || "USD",
          createdAt: new Date(),
          updatedAt: new Date(),
          isRemoved: false,
          wasExisting: false
        }
      ];
    });
    setInlineEditError(null);
  };

  const removeInlineEditTicketType = (ticketTypeId: string) => {
    setInlineEditTicketTypes((previous) => {
      const activeCount = previous.filter((ticketType) => !ticketType.isRemoved).length;
      if (activeCount <= 1) {
        return previous;
      }

      return previous.flatMap((ticketType) => {
        if (ticketType.id !== ticketTypeId) {
          return [ticketType];
        }
        if (ticketType.wasExisting) {
          return [{ ...ticketType, isRemoved: true, updatedAt: new Date() }];
        }
        return [];
      });
    });
    setInlineEditError(null);
  };

  const openInlineEventEditor = useCallback((scrollToSection = false) => {
    if (!detail) return;
    if (status === "cancelled") {
      setInlineEditError("Cancelled events can't be edited.");
      setInlineEditSuccess(null);
      setIsInlineEditing(false);
      return;
    }
    setInlineEditDraft(buildInlineEditDraft(detail));
    setInlineEditTicketTypes(buildInlineEditTicketTypeDrafts(detail));
    setInlineEditError(null);
    setInlineEditSuccess(null);
    setIsInlineEditing(true);
    if (scrollToSection) {
      requestAnimationFrame(() => {
        jumpToPanel(editSectionRef.current ?? eventSnapshotSectionRef.current);
      });
    }
  }, [detail, status]);

  useEffect(() => {
    if (handledEditRouteRef.current || !detail || !isHostUser) return;

    const params = new URLSearchParams(location.search);
    if (params.get("edit") !== "event") return;

    handledEditRouteRef.current = true;
    openInlineEventEditor(true);
  }, [detail, isHostUser, location.search, openInlineEventEditor]);

  useEffect(() => {
    if (!canManageGuestInvites || loading || error) return;
    const panel = new URLSearchParams(location.search).get("panel");
    if (panel !== "guests" && panel !== "invite") return;
    const target = panel === "invite" ? inviteSectionRef : attendeeSectionRef;
    const frame = requestAnimationFrame(() => jumpToPanel(target.current));
    return () => cancelAnimationFrame(frame);
  }, [canManageGuestInvites, detail?.id, error, loading, location.search]);

  const cancelInlineEventEditor = () => {
    if (!detail) return;
    setInlineEditDraft(buildInlineEditDraft(detail));
    setInlineEditTicketTypes(buildInlineEditTicketTypeDrafts(detail));
    setInlineEditError(null);
    setIsInlineEditing(false);
  };

  const saveInlineEventDetails = async () => {
    if (!db || !id || !detail) {
      setInlineEditError("Inline editing is unavailable right now.");
      return;
    }
    if (status === "cancelled") {
      setInlineEditError("Cancelled events can't be edited.");
      return;
    }

    const nextName = inlineEditDraft.eventName.trim();
    const nextLocation = inlineEditDraft.locationSummary.trim();
    const nextDescription = inlineEditDraft.description.trim();
    if (!nextName) {
      setInlineEditError("Event name is required.");
      return;
    }
    if (!nextLocation) {
      setInlineEditError("Location is required.");
      return;
    }

    const startDateTime = combineDateAndTime(
      inlineEditDraft.eventDate,
      inlineEditDraft.eventStartTime, detail.timeZone
    );
    if (!startDateTime) {
      setInlineEditError(TIME_ZONE_DATE_ERROR);
      return;
    }
    const endDateTime = combineDateAndTime(
      inlineEditDraft.eventEndDate,
      inlineEditDraft.eventEndTime, detail.timeZone
    );
    if (!endDateTime) {
      setInlineEditError(TIME_ZONE_DATE_ERROR);
      return;
    }
    if (endDateTime.getTime() <= startDateTime.getTime()) {
      setInlineEditError("The event must end after it starts.");
      return;
    }

    const updates: Record<string, unknown> = {
      eventName: nextName,
      name: nextName,
      description: nextDescription,
      startDateTime: startDateTime,
      dateTime: startDateTime,
      endDateTime,
      endAt: endDateTime,
      eventEndAt: endDateTime,
      tailgateEndAt: endDateTime,
      locationSummary: nextLocation,
      updatedAt: new Date()
    };

    const existingLocation = asRecord(detail.locationRaw);
    updates.location = existingLocation
      ? {
          ...existingLocation,
          label: nextLocation,
          displayAddress: nextLocation,
          description: nextLocation,
          formatted: nextLocation,
          formattedAddress: nextLocation,
          address: nextLocation,
          text: nextLocation,
          name: nextLocation,
          mainText: nextLocation
        }
      : {
          label: nextLocation,
          displayAddress: nextLocation,
          description: nextLocation,
          formatted: nextLocation,
          formattedAddress: nextLocation,
          address: nextLocation,
          text: nextLocation,
          name: nextLocation,
          mainText: nextLocation
        };

    if (detail.visibilityType === "open_paid") {
      const activeTicketDrafts = inlineEditTicketTypes.filter((ticketType) => !ticketType.isRemoved);
      if (activeTicketDrafts.length < 1) {
        setInlineEditError("Paid events need at least one active ticket type.");
        return;
      }
      if (activeTicketDrafts.length > MAX_TICKET_TYPES) {
        setInlineEditError(`You can add up to ${MAX_TICKET_TYPES} ticket types.`);
        return;
      }

      const now = new Date();
      const removedExistingDrafts = inlineEditTicketTypes.filter(
        (ticketType) => ticketType.isRemoved && ticketType.wasExisting
      );
      const normalizedActiveTicketTypes: EventTicketType[] = [];

      for (const [index, ticketType] of activeTicketDrafts.entries()) {
        const sanitizedName = sanitizeTicketTypeName(ticketType.name);
        if (!sanitizedName) {
          setInlineEditError(`Ticket type ${index + 1} needs a name.`);
          return;
        }

        const priceCents = parsePriceToCents(ticketType.price);
        if (!priceCents || priceCents < MIN_INLINE_TICKET_PRICE_CENTS) {
          setInlineEditError(
            `Ticket type "${sanitizedName}" must be priced at $20 or more.`
          );
          return;
        }

        const parsedCapacity = ticketType.quantityAvailable.trim()
          ? parseCapacity(ticketType.quantityAvailable)
          : null;
        if (ticketType.quantityAvailable.trim() && !parsedCapacity) {
          setInlineEditError(
            `Ticket type "${sanitizedName}" needs a whole-number capacity greater than 0.`
          );
          return;
        }

        normalizedActiveTicketTypes.push({
          id: ticketType.id || createInviteIdentifier(),
          name: sanitizedName,
          description: sanitizeTicketTypeDescription(ticketType.description),
          priceCents,
          currency: (ticketType.currency || detail.currency || "USD").toUpperCase(),
          quantityAvailable: parsedCapacity,
          sortOrder: index,
          isActive: true,
          createdAt: ticketType.createdAt ?? now,
          updatedAt: now
        });
      }

      if (!hasRequiredTicketTypes(normalizedActiveTicketTypes)) {
        setInlineEditError("Paid events need at least one ticket type.");
        return;
      }

      const normalizedRemovedTicketTypes: EventTicketType[] = removedExistingDrafts.map(
        (ticketType, index) => ({
          id: ticketType.id,
          name: sanitizeTicketTypeName(ticketType.name) || `Archived ticket type ${index + 1}`,
          description: sanitizeTicketTypeDescription(ticketType.description),
          priceCents:
            parsePriceToCents(ticketType.price) ??
            normalizedActiveTicketTypes[0]?.priceCents ??
            MIN_INLINE_TICKET_PRICE_CENTS,
          currency: (ticketType.currency || detail.currency || "USD").toUpperCase(),
          quantityAvailable: ticketType.quantityAvailable.trim()
            ? parseCapacity(ticketType.quantityAvailable)
            : null,
          sortOrder: normalizedActiveTicketTypes.length + index,
          isActive: false,
          createdAt: ticketType.createdAt ?? now,
          updatedAt: now
        })
      );

      const normalizedTicketTypes = [
        ...normalizedActiveTicketTypes,
        ...normalizedRemovedTicketTypes
      ];
      const lowestPriceCents = resolveLowestTicketTypePriceCents(normalizedActiveTicketTypes);
      if (!lowestPriceCents || lowestPriceCents < MIN_INLINE_TICKET_PRICE_CENTS) {
        setInlineEditError("Paid events require at least one ticket type priced at $20 or more.");
        return;
      }

      const activeCapacities = normalizedActiveTicketTypes.map(
        (ticketType) => ticketType.quantityAvailable
      );
      const hasEventCapacity = activeCapacities.every(
        (capacity): capacity is number => typeof capacity === "number" && capacity > 0
      );

      updates.ticketTypes = normalizedTicketTypes;
      updates.priceCents = lowestPriceCents;
      updates.ticketPriceCents = lowestPriceCents;
      updates.capacity = hasEventCapacity
        ? activeCapacities.reduce((sum, capacity) => sum + capacity, 0)
        : null;
      updates.currency = (detail.currency || "USD").toUpperCase();
    }

    setInlineEditSaving(true);
    setInlineEditError(null);
    try {
      await updateDoc(doc(db, "tailgateEvents", id), updates);
      setInlineEditSuccess("Event details updated.");
      setIsInlineEditing(false);
    } catch (saveError) {
      console.error("Failed to save inline event details", saveError);
      setInlineEditError("Unable to save event details. Please try again.");
    } finally {
      setInlineEditSaving(false);
    }
  };

  const copyTailgateEvent = async () => {
    if (!db || !id || !detail || !user?.uid) {
      setCopyEventFeedback({ tone: "error", text: "Event copy is unavailable right now." });
      return;
    }
    if (!isEventHost) {
      setCopyEventFeedback({ tone: "error", text: "Only the primary host can copy this event." });
      return;
    }

    setCopyEventSaving(true);
    setCopyEventFeedback(null);

    try {
      const now = new Date();
      const eventSnapshot = await getDoc(doc(db, "tailgateEvents", id));
      const sourceData = eventSnapshot.exists()
        ? (eventSnapshot.data() as Record<string, unknown>)
        : {};
      const sourceMetadata = asRecord(sourceData.metadata);
      let copiedHostName = firstString(user.displayName, detail.hostName) ?? "Host";

      try {
        const hostProfile = await getDoc(doc(db, "users", user.uid));
        if (hostProfile.exists()) {
          const hostData = hostProfile.data() as Record<string, unknown>;
          copiedHostName =
            firstString(hostData.displayName, hostData.name, hostData.fullName, copiedHostName) ??
            copiedHostName;
        }
      } catch (hostProfileError) {
        console.warn("Failed to resolve host profile for copied tailgate", hostProfileError);
      }

      const copiedTitle = `${detail.eventName} (Copy)`;
      const copiedCoverImageUrls = detail.coverImageUrls;
      const primaryCover = copiedCoverImageUrls[0] ?? null;
      const copiedStartDateTime = detail.startDateTime;
      const copiedTicketSalesCloseDaysBefore =
        detail.visibilityType === "open_paid"
          ? copiedStartDateTime && detail.ticketSalesCloseAt
            ? Math.max(
                0,
                Math.round(
                  (copiedStartDateTime.getTime() - detail.ticketSalesCloseAt.getTime()) /
                    DAY_IN_MS
                )
              )
            : 0
          : null;
      const copiedTicketSalesCloseAt =
        copiedStartDateTime && copiedTicketSalesCloseDaysBefore !== null
          ? new Date(
              copiedStartDateTime.getTime() - copiedTicketSalesCloseDaysBefore * DAY_IN_MS
            )
          : null;
      const copiedTicketTypes = Array.isArray(sourceData.ticketTypes)
        ? sourceData.ticketTypes.map((ticketType, index) => {
            const ticketTypeRecord = asRecord(ticketType);
            if (!ticketTypeRecord) return ticketType;
            return {
              ...ticketTypeRecord,
              sortOrder: coerceNumber(ticketTypeRecord.sortOrder) ?? index,
              createdAt: ticketTypeRecord.createdAt ?? now,
              updatedAt: now
            };
          })
        : detail.ticketTypes.map((ticketType, index) => ({
            ...ticketType,
            sortOrder: ticketType.sortOrder ?? index,
            createdAt: ticketType.createdAt ?? now,
            updatedAt: now
          }));
      const copiedQuizQuestions = (
        quizQuestions.length > 0 ? quizQuestions : detail.quiz?.questions ?? []
      )
        .filter((question) => question.questionText.trim() !== "")
        .map((question) => ({
          id: question.id,
          questionText: question.questionText.trim(),
          choices: question.choices.map((choice) => ({
            id: choice.id,
            text: choice.text.trim()
          })),
          correctChoiceId: question.correctChoiceId,
          type: question.type
        }));
      const copiedQuizTitle = quizTitle.trim() || detail.quiz?.title.trim() || "";
      const shouldCopyQuiz =
        detail.visibilityType === "private" &&
        copiedQuizTitle.length > 0 &&
        copiedQuizQuestions.length > 0;
      const scheduleStepsToCopy = timelineEnabledForEvent
        ? timelineSteps.filter((step) => step.timestampStart.getTime() > 0)
        : [];
      const shouldCopySchedule = scheduleStepsToCopy.length > 0;

      const copyPayload: Record<string, unknown> = {
        ...sourceData,
        creatorTimeZone: deviceTimeZone(),
        eventName: copiedTitle,
        name: copiedTitle,
        hostUserId: user.uid,
        hostId: user.uid,
        hostName: copiedHostName,
        hostEmail: user.email ?? firstString(sourceData.hostEmail) ?? "",
        attendees: [],
        draftInvitees: detail.visibilityType === "private"
          ? copyInviteDrafts([
              ...(Array.isArray(sourceData.attendees) ? sourceData.attendees : []),
              ...(Array.isArray(sourceData.draftInvitees) ? sourceData.draftInvitees : [])
            ], detail.hostId, createInviteIdentifier)
          : [],
        inviteDeliveryMode: detail.visibilityType === "private" ? "manual" : "automatic",
        attendeeIds: [],
        attendeeUserIds: [],
        attendeesUserIds: [],
        goingUserIds: [],
        rsvpUserIds: [],
        pendingUserIds: [],
        rsvpPendingUserIds: [],
        invitedUserIds: [],
        coHostIds: [],
        coHostInvites: [],
        rsvpsConfirmed: 0,
        confirmedCount: 0,
        rsvpConfirmedCount: 0,
        attendeeCount: 0,
        rsvpsPending: 0,
        pendingCount: 0,
        rsvpPendingCount: 0,
        confirmedPaidCount: 0,
        confirmedPurchaseCount: 0,
        purchaseCount: 0,
        ticketsSold: 0,
        soldCount: 0,
        ticketsPurchased: 0,
        paidAttendees: 0,
        checkedInCount: 0,
        grossRevenueCents: 0,
        platformFeeRevenueCents: 0,
        ticketTypeConfirmedSoldCount: {},
        ticketSalesCloseDaysBefore: copiedTicketSalesCloseDaysBefore,
        ticketSalesCutoffDays: copiedTicketSalesCloseDaysBefore,
        ticketSalesCloseAt: copiedTicketSalesCloseAt,
        ticketSalesCutoffAt: copiedTicketSalesCloseAt,
        salesCloseAt: copiedTicketSalesCloseAt,
        payoutStatus: "pending",
        stripePayoutStatus: null,
        transferStatus: null,
        payout: null,
        payouts: null,
        status: "upcoming",
        eventStatus: "upcoming",
        cancelledAt: null,
        cancellationReason: null,
        coverImageUrls: copiedCoverImageUrls,
        coverImageUrl: primaryCover,
        coverPhotoUrl: primaryCover,
        imageUrl: primaryCover,
        cover: primaryCover
          ? {
              url: primaryCover,
              imageUrl: primaryCover,
              downloadUrl: primaryCover,
              coverImageUrls: copiedCoverImageUrls
            }
          : null,
        media: primaryCover
          ? {
              coverImageUrl: primaryCover,
              coverImageUrls: copiedCoverImageUrls,
              imageUrl: primaryCover
            }
          : null,
        hasEventFeed: true,
        timelineEnabled: shouldCopySchedule,
        schedulePublished: false,
        copiedFromEventId: id,
        copiedAt: now,
        createdVia: "web",
        metadata: {
          ...(sourceMetadata ?? {}),
          copiedFromEventId: id,
          copiedViaWebsite: true
        },
        createdAt: now,
        updatedAt: now
      };

      copyPayload.ticketTypes = copiedTicketTypes;
      copyPayload.quiz = shouldCopyQuiz
        ? {
            title: copiedQuizTitle,
            questions: copiedQuizQuestions
          }
        : null;

      const created = await addDoc(collection(db, "tailgateEvents"), copyPayload);

      try {
        if (shouldCopyQuiz) {
          await addDoc(collection(db, "tailgateEvents", created.id, "quizzes"), {
            eventId: created.id,
            title: copiedQuizTitle,
            questions: copiedQuizQuestions,
            createdBy: user.uid,
            createdAt: now,
            updatedAt: now
          });
        }
        if (shouldCopySchedule) {
          const scheduleCollection = collection(db, "tailgateEvents", created.id, "schedule");
          await Promise.all(
            scheduleStepsToCopy.map((step) =>
              addDoc(scheduleCollection, {
                title: step.title,
                description: step.description ?? "",
                timestampStart: step.timestampStart,
                timestampEnd: step.timestampEnd ?? null,
                createdAt: now,
                updatedAt: now
              })
            )
          );
        }
      } catch (addOnCopyError) {
        console.warn("Tailgate copied, but optional add-ons were not fully copied", addOnCopyError);
      }

      navigate(`/tailgates/${created.id}?edit=event`);
    } catch (copyError) {
      console.error("Failed to copy tailgate event", copyError);
      setCopyEventFeedback({
        tone: "error",
        text: "Unable to copy this event. Please try again."
      });
    } finally {
      setCopyEventSaving(false);
    }
  };

  const updateGuestRsvp = async (nextStatus: GuestRsvpChoice) => {
    if (!detail || !id || !db || isHostUser || rsvpSaving) return;

    const inviteAttendee = rsvpAttendee;
    const useInviteRsvpFlow =
      detail.visibilityType === "private" &&
      Boolean(inviteAttendee?.id) &&
      (Boolean(user?.uid) || Boolean(inviteAttendee?.token));
    const canFallbackToDirectUpdate = Boolean(user?.uid);

    if (!useInviteRsvpFlow && !canFallbackToDirectUpdate) {
      setRsvpError("Sign in or open your invite link to RSVP.");
      return;
    }
    if (userRsvpStatus === nextStatus && !useInviteRsvpFlow) return;

    const eventRef = doc(db, "tailgateEvents", id);
    setRsvpSaving(true);
    setRsvpPendingChoice(nextStatus);
    setRsvpError(null);
    setRsvpSuccess(null);

    try {
      if (useInviteRsvpFlow && inviteAttendee) {
        const canSubmitPlusGuests =
          detail.visibilityType === "private" &&
          detail.allowGuestPlusOnInvite === true &&
          nextStatus === "Attending";
        const incompleteGuest = invitePlusGuests.find((guest) => {
          const phoneDigits = toPhoneDigits(guest.phone);
          return phoneDigits.length > 0 && phoneDigits.length < 10;
        });
        if (canSubmitPlusGuests && incompleteGuest) {
          setRsvpError("Enter a full 10-digit phone number for each guest contact.");
          return;
        }

        const totalGuestsRequested = canSubmitPlusGuests
          ? Math.max(0, Number(inviteGuestCount || "0") || 0)
          : 0;
        const payloadGuests = canSubmitPlusGuests
          ? invitePlusGuests
              .map((guest) => ({
                attendeeId: guest.attendeeId,
                name: guest.name.trim(),
                phone: formatPhoneInput(guest.phone).trim()
              }))
              .filter((guest) => toPhoneDigits(guest.phone).length === 10)
          : [];
        const payload: InviteRsvpPayload = {
          eventId: id,
          guestId: inviteAttendee.id,
          token: inviteAttendee.token,
          rsvpStatus: nextStatus === "Attending" ? "yes" : "no",
          anonymousGuestCount:
            canSubmitPlusGuests
              ? Math.max(totalGuestsRequested - payloadGuests.length, 0)
              : 0,
          additionalGuests: payloadGuests
        };

        if (user?.uid) {
          if (!firebaseFunctions) {
            throw new Error("Firebase functions are unavailable.");
          }
          const submitInviteRsvp = httpsCallable(firebaseFunctions, "submitInviteRsvp");
          try {
            await submitInviteRsvp(payload);
          } catch (callableError) {
            if (inviteAttendee.id && inviteAttendee.token && isUnauthenticatedError(callableError)) {
              await submitInviteRsvpViaHttp(payload);
            } else {
              throw callableError;
            }
          }
        } else {
          await submitInviteRsvpViaHttp(payload);
        }

        const refreshedSnapshot = await getDoc(eventRef);
        if (!refreshedSnapshot.exists()) {
          setRsvpError("Tailgate not found.");
          return;
        }
        const refreshedData = refreshedSnapshot.data() as Record<string, unknown>;
        setDetail((previous) => {
          if (!previous) return previous;
          return {
            ...previous,
            attendees: normalizeAttendees(
              refreshedData.attendees,
              previous.hostId,
              previous.hostName
            )
          };
        });
      } else {
        const snapshot = await getDoc(eventRef);
        if (!snapshot.exists()) {
          setRsvpError("Tailgate not found.");
          return;
        }

        const eventData = snapshot.data() as Record<string, unknown>;
        const attendeesRaw = Array.isArray(eventData.attendees)
          ? [...eventData.attendees]
          : [];
        const attendeeIndex = attendeesRaw.findIndex((entry) => {
          const attendeeRecord = asRecord(entry);
          if (!attendeeRecord) return false;
          const attendeeUserId = firstString(
            attendeeRecord.userId,
            attendeeRecord.uid,
            attendeeRecord.id
          );
          return attendeeUserId === user?.uid;
        });

        const fallbackName = firstString(user?.displayName, user?.email) ?? "Guest";

        if (attendeeIndex >= 0) {
          const existing = asRecord(attendeesRaw[attendeeIndex]) ?? {};
          attendeesRaw[attendeeIndex] = {
            ...existing,
            id: firstString(existing.id, user?.uid) ?? user?.uid,
            userId:
              firstString(existing.userId, existing.uid, existing.id, user?.uid) ??
              user?.uid,
            name:
              firstString(
                existing.name,
                existing.displayName,
                user?.displayName,
                user?.email
              ) ?? fallbackName,
            displayName:
              firstString(
                existing.displayName,
                existing.name,
                user?.displayName,
                user?.email
              ) ?? fallbackName,
            status: nextStatus
          };
        } else if (user?.uid) {
          attendeesRaw.push({
            id: user.uid,
            userId: user.uid,
            name: fallbackName,
            displayName: fallbackName,
            status: nextStatus
          });
        }

        await updateDoc(eventRef, { attendees: attendeesRaw });
        setDetail((previous) => {
          if (!previous) return previous;
          return {
            ...previous,
            attendees: normalizeAttendees(
              attendeesRaw,
              previous.hostId,
              previous.hostName
            )
          };
        });
      }

      setRsvpDraftChoice(nextStatus);
      setRsvpSuccess(nextStatus === "Attending" ? "RSVP updated to Going." : "RSVP updated to Not Going.");
    } catch (rsvpUpdateError) {
      console.error("Failed to update RSVP", rsvpUpdateError);
      const code = errorCodeValue(rsvpUpdateError);
      if (code.includes("not-found")) {
        setRsvpError("Invite not found.");
      } else if (code.includes("permission-denied")) {
        setRsvpError("This invite is not valid.");
      } else if (code.includes("unauthenticated")) {
        setRsvpError("Sign in or use your invite link to RSVP.");
      } else {
        setRsvpError("Unable to update RSVP right now.");
      }
    } finally {
      setRsvpSaving(false);
      setRsvpPendingChoice(null);
    }
  };

  const handleOpenFreePartySizeChange = (value: string) => {
    const digitsOnly = value.replace(/\D/g, "");
    if (!digitsOnly) {
      setOpenFreePartySize(1);
      return;
    }
    setOpenFreePartySize(clampOpenFreePartySize(Number(digitsOnly)));
  };

  const adjustOpenFreePartySize = (delta: number) => {
    setOpenFreePartySize((previous) => clampOpenFreePartySize(previous + delta));
  };

  const saveOpenFreeRsvp = async () => {
    if (!detail || !id || !db || detail.visibilityType !== "open_free" || isHostUser) return;
    if (!user?.uid) {
      navigate(
        `/login?mode=login&redirect=${encodeURIComponent(`${location.pathname}${location.search}`)}`
      );
      return;
    }

    const safePartySize = clampOpenFreePartySize(openFreePartySize);
    const plusGuestCount = Math.max(0, safePartySize - 1);

    setRsvpSaving(true);
    setRsvpPendingChoice("Attending");
    setRsvpError(null);
    setRsvpSuccess(null);

    try {
      if (!firebaseFunctions) {
        throw new Error("Firebase functions are unavailable.");
      }

      const submitAuthenticatedEventRsvp = httpsCallable<
        { eventId: string; rsvpStatus: "yes" | "no"; anonymousGuestCount: number },
        { ok?: boolean; status?: string }
      >(firebaseFunctions, "submitAuthenticatedEventRsvp");

      await submitAuthenticatedEventRsvp({
        eventId: id,
        rsvpStatus: "yes",
        anonymousGuestCount: plusGuestCount
      });

      const refreshedSnapshot = await getDoc(doc(db, "tailgateEvents", id));
      if (refreshedSnapshot.exists()) {
        const refreshedData = refreshedSnapshot.data() as Record<string, unknown>;
        setDetail((previous) => {
          if (!previous) return previous;
          return {
            ...previous,
            attendees: normalizeAttendees(
              refreshedData.attendees,
              previous.hostId,
              previous.hostName
            )
          };
        });
      }

      setRsvpSuccess(isOpenFreeUserGoing ? "Your group size was updated." : "You're on the list.");
    } catch (error) {
      console.error("Failed to save open free RSVP", error);
      setRsvpError("Unable to save RSVP right now.");
    } finally {
      setRsvpSaving(false);
      setRsvpPendingChoice(null);
    }
  };

  const openMaps = () => {
    if (!canOpenMaps) return;
    const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
      locationDirectionQuery
    )}`;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const copyEventShareLink = () => {
    const shareUrl = `${window.location.origin}/tailgates/${detail?.id ?? id ?? ""}`;
    navigator.clipboard?.writeText(shareUrl);
  };

  const goToPreviousCoverImage = () => {
    if (!hasMultipleCoverImages) return;
    setActiveCoverIndex((current) =>
      current <= 0 ? coverImageUrls.length - 1 : current - 1
    );
  };

  const goToNextCoverImage = () => {
    if (!hasMultipleCoverImages) return;
    setActiveCoverIndex((current) =>
      current >= coverImageUrls.length - 1 ? 0 : current + 1
    );
  };

  const handleActiveCoverImageError = (rawUrl: string, renderedUrl: string) => {
    const normalizedRaw = rawUrl.trim();
    setRecoveringCoverImageByRaw((previous) => ({
      ...previous,
      [rawUrl]: true,
      [normalizedRaw]: true
    }));

    void (async () => {
      const recovered = await createCoverBlobFallback(rawUrl);
      setRecoveringCoverImageByRaw((previous) => {
        const next = { ...previous };
        delete next[rawUrl];
        delete next[normalizedRaw];
        return next;
      });

      if (recovered) {
        setCoverImageLoadErrorsByRaw((previous) => {
          const next = { ...previous };
          delete next[rawUrl];
          delete next[normalizedRaw];
          return next;
        });
        return;
      }

      setCoverImageLoadErrorsByRaw((previous) => ({
        ...previous,
        [rawUrl]: renderedUrl,
        [normalizedRaw]: renderedUrl
      }));
    })();
  };

  const handleCheckoutPress = async () => {
    if (!detail || !canPurchaseTickets || isCheckoutLoading) {
      return;
    }
    if (!selectedTicketType) {
      setCheckoutError("Select a ticket type to continue.");
      return;
    }
    if (!user) {
      setCheckoutError("Please sign in to purchase tickets.");
      return;
    }
    if (isTicketSalesClosed) {
      setCheckoutError("Ticket sales are closed for this event.");
      return;
    }
    if (!firebaseFunctions) {
      setCheckoutError("Checkout is unavailable right now.");
      return;
    }

    setCheckoutError(null);
    setIsCheckoutLoading(true);

    const sanitizedQuantity = Math.max(
      1,
      Number.isFinite(maxSelectableQuantity)
        ? Math.min(ticketQuantity, maxSelectableQuantity)
        : ticketQuantity
    );
    if (sanitizedQuantity !== ticketQuantity) {
      setTicketQuantity(sanitizedQuantity);
    }

    try {
      const { successUrl, cancelUrl } = checkoutReturnUrls(window.location.origin, detail.id);
      const createSession = httpsCallable(
        firebaseFunctions,
        "createTailgateCheckoutSession"
      );
      const attribution = capturePaidTailgateAttribution();
      const result = await createSession({
        tailgateId: detail.id,
        ticketTypeId: selectedTicketType.id,
        quantity: sanitizedQuantity,
        channel: "web",
        source: attribution.source,
        utm_source: attribution.source,
        utm_medium: attribution.medium,
        utm_campaign: attribution.campaign,
        utmMedium: attribution.medium,
        utmCampaign: attribution.campaign,
        successUrl,
        cancelUrl
      });
      const data = result.data as {
        purchaseId?: string | null;
        checkoutUrl?: string | null;
      };

      if (!data?.checkoutUrl) {
        setCheckoutError("Checkout session unavailable. Please try again.");
        return;
      }

      trackPaidTailgateEvent("checkout_started", {
        tailgateId: detail.id,
        hostId: detail.hostId,
        ticketTypeId: selectedTicketType.id,
        price: selectedTicketType.priceCents / 100,
        quantity: sanitizedQuantity,
        purchaseId: data.purchaseId ?? undefined,
        dedupeKey: `checkout:${data.purchaseId ?? `${detail.id}:${selectedTicketType.id}:${sanitizedQuantity}`}`
      });

      window.location.assign(data.checkoutUrl);
    } catch (checkoutFailure) {
      const message =
        checkoutFailure instanceof Error
          ? checkoutFailure.message
          : "Unable to start checkout right now.";
      const errorDetails =
        checkoutFailure && typeof checkoutFailure === "object" && "details" in checkoutFailure
          ? (checkoutFailure as { details?: Record<string, unknown> }).details
          : undefined;
      const remainingFromError =
        typeof errorDetails?.remaining === "number" && Number.isFinite(errorDetails.remaining)
          ? Math.max(0, Math.floor(errorDetails.remaining))
          : null;
      const limitedTicketTypeName =
        typeof errorDetails?.ticketTypeName === "string" && errorDetails.ticketTypeName.trim().length > 0
          ? errorDetails.ticketTypeName.trim()
          : selectedTicketType?.name ?? "this ticket type";

      if (message.includes("TICKET_TYPE_LIMIT_EXCEEDED")) {
        if (remainingFromError !== null) {
          setCheckoutError(
            remainingFromError === 0
              ? `${limitedTicketTypeName} is sold out.`
              : `Only ${remainingFromError} ${limitedTicketTypeName} ticket${
                  remainingFromError === 1 ? "" : "s"
                } left.`
          );
        } else {
          setCheckoutError(`Availability changed for ${limitedTicketTypeName}.`);
        }
      } else if (message.includes("TICKET_TYPE_SOLD_OUT")) {
        setCheckoutError("This ticket type is sold out.");
      } else if (message.includes("SOLD_OUT")) {
        setCheckoutError("This tailgate is sold out.");
      } else if (message.includes("SALES_CLOSED")) {
        setCheckoutError("Ticket sales are closed for this event.");
      } else if (message.includes("unauthenticated")) {
        setCheckoutError("Please sign in again.");
      } else {
        setCheckoutError("Unable to start checkout. Please try again.");
      }
    } finally {
      setIsCheckoutLoading(false);
    }
  };

  const dropLocationPin = () => {
    if (!detail || !id || !db) return;
    const firestore = db;
    if (!navigator.geolocation) {
      void showDialogAlert({
        title: "Location unavailable",
        message: "Geolocation is not supported in this browser."
      });
      return;
    }

    setPinning(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        const baseLocationRecord = asRecord(detail.locationRaw) ?? {};
        const nextLocation = {
          ...baseLocationRecord,
          pin: {
            lat,
            lng,
            timestamp: new Date().toISOString()
          }
        };

        try {
          await updateDoc(doc(firestore, "tailgateEvents", id), {
            location: nextLocation,
            locationCoords: { lat, lng }
          });
        } catch (updateError) {
          console.error("Failed to pin location", updateError);
          await showDialogAlert({
            title: "Pin failed",
            message: "Unable to save location pin. Try again."
          });
        } finally {
          setPinning(false);
        }
      },
      (geoError) => {
        console.error("Failed to get current location", geoError);
        void showDialogAlert({
          title: "Location access denied",
          message: "Unable to access your location."
        });
        setPinning(false);
      },
      { enableHighAccuracy: true, timeout: 12000 }
    );
  };

  const openCancelTailgateModal = () => {
    if (!isHostUser || status === "cancelled" || cancelTailgateSubmitting || hasEventStarted) return;
    setIsCancelTailgateModalOpen(true);
  };

  const closeCancelTailgateModal = () => {
    if (cancelTailgateSubmitting) return;
    setIsCancelTailgateModalOpen(false);
  };

  const cancelTailgate = async () => {
    if (!detail || !id || !db) return;
    if (!isHostUser || cancelTailgateSubmitting || status === "cancelled") return;
    if (hasEventStarted) {
      setCancelTailgateFeedback({
        tone: "error",
        text: "Events cannot be cancelled after the start time."
      });
      setIsCancelTailgateModalOpen(false);
      return;
    }

    setCancelTailgateSubmitting(true);
    setCancelTailgateFeedback(null);
    try {
      await updateDoc(doc(db, "tailgateEvents", id), {
        status: "cancelled",
        cancelledAt: serverTimestamp()
      });
      setIsCancelTailgateModalOpen(false);
      setCancelTailgateFeedback({
        tone: "success",
        text: isPaidTailgate
          ? "Tailgate cancelled. Refunds are now processing automatically."
          : "Tailgate cancelled."
      });
    } catch (cancelError) {
      console.error("Failed to cancel tailgate", cancelError);
      setCancelTailgateFeedback({
        tone: "error",
        text: "Unable to cancel event. Try again."
      });
    } finally {
      setCancelTailgateSubmitting(false);
    }
  };

  const scrollToAttendees = () => {
    jumpToPanel(attendeeSectionRef.current);
  };

  const scrollToInvites = () => {
    jumpToPanel(inviteSectionRef.current);
  };

  const scrollToTimeline = () => {
    timelineSectionRef.current?.scrollIntoView({ behavior: eventScrollBehavior(), block: "start" });
  };

  const scrollToQuiz = () => {
    quizSectionRef.current?.scrollIntoView({ behavior: eventScrollBehavior(), block: "start" });
  };

  const updateQuizQuestionText = (text: string) => {
    setQuizQuestions((previous) => {
      const next = [...previous];
      const target = next[currentQuizQuestionIndex];
      if (!target) return previous;
      next[currentQuizQuestionIndex] = {
        ...target,
        questionText: text
      };
      return next;
    });

    setQuizErrors((previous) => {
      const next = { ...previous };
      const current = next[currentQuizQuestionIndex];
      if (!current?.questionText || !text.trim()) return previous;
      const updated: QuizQuestionError = { ...current };
      delete updated.questionText;
      if (!updated.choices && !updated.correctChoiceId) {
        delete next[currentQuizQuestionIndex];
      } else {
        next[currentQuizQuestionIndex] = updated;
      }
      return next;
    });
    setQuizValidationMessage(null);
    setQuizError(null);
    setQuizSuccess(null);
  };

  const updateQuizChoiceText = (choiceId: string, text: string) => {
    setQuizQuestions((previous) => {
      const next = [...previous];
      const target = next[currentQuizQuestionIndex];
      if (!target) return previous;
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

    setQuizErrors((previous) => {
      const next = { ...previous };
      const current = next[currentQuizQuestionIndex];
      const choiceErrors = current?.choices;
      if (!choiceErrors?.[choiceId] || !text.trim()) return previous;
      const updatedChoiceErrors = { ...choiceErrors };
      delete updatedChoiceErrors[choiceId];
      const updated: QuizQuestionError = {
        ...current,
        choices: Object.keys(updatedChoiceErrors).length > 0 ? updatedChoiceErrors : undefined
      };
      if (!updated.questionText && !updated.correctChoiceId && !updated.choices) {
        delete next[currentQuizQuestionIndex];
      } else {
        next[currentQuizQuestionIndex] = updated;
      }
      return next;
    });
    setQuizValidationMessage(null);
    setQuizError(null);
    setQuizSuccess(null);
  };

  const setQuizCorrectChoice = (choiceId: string) => {
    setQuizQuestions((previous) => {
      const next = [...previous];
      const target = next[currentQuizQuestionIndex];
      if (!target) return previous;
      next[currentQuizQuestionIndex] = {
        ...target,
        correctChoiceId: choiceId
      };
      return next;
    });

    setQuizErrors((previous) => {
      const next = { ...previous };
      const current = next[currentQuizQuestionIndex];
      if (!current?.correctChoiceId) return previous;
      const updated: QuizQuestionError = { ...current };
      delete updated.correctChoiceId;
      if (!updated.questionText && !updated.choices) {
        delete next[currentQuizQuestionIndex];
      } else {
        next[currentQuizQuestionIndex] = updated;
      }
      return next;
    });
    setQuizValidationMessage(null);
    setQuizError(null);
    setQuizSuccess(null);
  };

  const isQuizQuestionComplete = (question: QuizQuestion): boolean => {
    if (!question.questionText.trim()) return false;
    if (question.choices.some((choice) => !choice.text.trim())) return false;
    if (!question.correctChoiceId) return false;
    return true;
  };

  const setQuizQuestionType = (type: "multiple" | "truefalse") => {
    setQuizQuestions((previous) => {
      const next = [...previous];
      const target = next[currentQuizQuestionIndex];
      if (!target) return previous;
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
    setQuizErrors((previous) => {
      const next = { ...previous };
      delete next[currentQuizQuestionIndex];
      return next;
    });
    setQuizValidationMessage(null);
    setQuizError(null);
    setQuizSuccess(null);
  };

  const handleAddQuizQuestion = () => {
    if (quizQuestions.length >= MAX_QUIZ_QUESTIONS) {
      setQuizValidationMessage(`Maximum of ${MAX_QUIZ_QUESTIONS} questions allowed.`);
      return;
    }
    const newQuestion = createEmptyQuizQuestion(quizQuestions);
    setQuizQuestions((previous) => [...previous, newQuestion]);
    setCurrentQuizQuestionIndex(quizQuestions.length);
    setQuizValidationMessage(null);
    setQuizError(null);
    setQuizSuccess(null);
  };

  const handleDeleteCurrentQuizQuestion = () => {
    if (quizQuestions.length === 1) {
      setQuizQuestions([createEmptyQuizQuestion([])]);
      setCurrentQuizQuestionIndex(0);
      setQuizErrors({});
      setQuizValidationMessage(null);
      setQuizError(null);
      return;
    }

    const deleteIndex = currentQuizQuestionIndex;
    const nextQuestions = quizQuestions.filter((_, index) => index !== deleteIndex);
    setQuizQuestions(nextQuestions);
    setQuizErrors((previous) => {
      const next: Record<number, QuizQuestionError> = {};
      Object.entries(previous).forEach(([indexKey, value]) => {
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
    setQuizError(null);
    setQuizSuccess(null);
  };

  const validateQuizDraft = (): boolean => {
    let valid = true;
    const nextErrors: Record<number, QuizQuestionError> = {};
    const normalizedTitle = quizTitle.trim();
    setQuizValidationMessage(null);
    setQuizError(null);

    if (!normalizedTitle) {
      setQuizTitleError("Quiz name is required.");
      valid = false;
    } else {
      setQuizTitleError("");
    }

    const filledQuestions = quizQuestions.filter(
      (question) => question.questionText.trim() !== ""
    );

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

  const saveQuiz = async () => {
    if (!db || !id || !detail) {
      setQuizError("Quiz is unavailable right now.");
      return;
    }
    if (!user?.uid) {
      setQuizError("Sign in to save quiz changes.");
      return;
    }
    if (!canManageQuiz) {
      setQuizError("Quiz management is available for hosts of invite-only events.");
      return;
    }
    if (!validateQuizDraft()) {
      setQuizError("Complete quiz details before saving.");
      return;
    }

    const normalizedQuestions = quizQuestions
      .filter((question) => question.questionText.trim() !== "")
      .map((question) => ({
        id: question.id,
        questionText: question.questionText.trim(),
        choices: question.choices.map((choice) => ({
          id: choice.id,
          text: choice.text.trim()
        })),
        correctChoiceId: question.correctChoiceId,
        type: question.type
      }));

    const payload = {
      eventId: id,
      title: quizTitle.trim(),
      questions: normalizedQuestions,
      createdBy: user.uid,
      updatedAt: new Date()
    };

    setQuizSaving(true);
    setQuizError(null);
    setQuizSuccess(null);
    try {
      if (quizDocId) {
        await updateDoc(doc(db, "tailgateEvents", id, "quizzes", quizDocId), payload);
      } else {
        await addDoc(collection(db, "tailgateEvents", id, "quizzes"), {
          ...payload,
          createdAt: new Date()
        });
      }

      await updateDoc(doc(db, "tailgateEvents", id), {
        quiz: {
          title: quizTitle.trim(),
          questions: normalizedQuestions
        },
        updatedAt: new Date()
      });
      setQuizSuccess(quizDocId ? "Quiz updated." : "Quiz saved.");
    } catch (saveError) {
      console.error("Failed to save quiz", saveError);
      setQuizError("Unable to save quiz.");
    } finally {
      setQuizSaving(false);
    }
  };

  const resetTimelineDraft = () => {
    setEditingTimelineId(null);
    setTimelineDraft({
      title: "",
      description: "",
      startTime: detail?.startDateTime ? toTimeInput(detail.startDateTime, detail.timeZone) : "09:00",
      durationHours: "0",
      durationMinutes: "0",
      durationSeconds: "0"
    });
  };

  const saveEventStartTime = async () => {
    if (!db || !id) return;
    const matches = eventStartInput.match(/^(\d{2}):(\d{2})$/);
    if (!matches) {
      setTimelineError("Countdown target time is invalid.");
      return;
    }

    const baseDate = timelineCountdownTarget;
    if (!baseDate) { setTimelineError("Set the tailgate date before setting a countdown target."); return; }
    const targetUpdate = scheduleTargetUpdate(baseDate, eventStartInput, detail?.timeZone);
    if (!targetUpdate) { setTimelineError(TIME_ZONE_DATE_ERROR); return; }

    try {
      setTimelineError(null);
      await updateDoc(doc(db, "tailgateEvents", id), targetUpdate);
    } catch (saveError) {
      console.error("Failed to save countdown target time", saveError);
      setTimelineError("Unable to save countdown target time.");
    }
  };

  const saveTimelineStep = async () => {
    if (!db || !id || !timelineBaseEventTime) {
      setTimelineError("Timeline is unavailable right now.");
      return;
    }

    const title = timelineDraft.title.trim();
    if (!title) {
      setTimelineError("Timeline step title is required.");
      return;
    }

    const durationHours = parseDurationPart(timelineDraft.durationHours);
    const durationMinutes = parseDurationPart(timelineDraft.durationMinutes);
    const durationSeconds = parseDurationPart(timelineDraft.durationSeconds);
    const window = buildTimelineWindow(
      timelineBaseEventTime,
      timelineDraft.startTime,
      durationHours,
      durationMinutes,
      durationSeconds,
      detail?.timeZone
    );
    if (!window) {
      setTimelineError("Timeline start time is invalid.");
      return;
    }

    setTimelineSaving(true);
    setTimelineError(null);
    try {
      const scheduleData = {
        title,
        description: timelineDraft.description.trim(),
        timestampStart: window.start,
        timestampEnd: window.end,
        updatedAt: new Date()
      };

      if (editingTimelineId) {
        await updateDoc(
          doc(db, "tailgateEvents", id, "schedule", editingTimelineId),
          scheduleData
        );
      } else {
        await addDoc(collection(db, "tailgateEvents", id, "schedule"), {
          ...scheduleData,
          createdAt: new Date()
        });
      }
      resetTimelineDraft();
    } catch (saveError) {
      console.error("Failed to save timeline step", saveError);
      setTimelineError("Unable to save timeline step.");
    } finally {
      setTimelineSaving(false);
    }
  };

  const editTimelineStep = (step: TimelineStep) => {
    const endTime = step.timestampEnd ?? step.timestampStart;
    const diffMs = Math.max(endTime.getTime() - step.timestampStart.getTime(), 0);
    const hours = Math.floor(diffMs / (60 * 60 * 1000));
    const minutes = Math.floor((diffMs % (60 * 60 * 1000)) / (60 * 1000));
    const seconds = Math.floor((diffMs % (60 * 1000)) / 1000);

    setEditingTimelineId(step.id);
    setTimelineDraft({
      title: step.title,
      description: step.description ?? "",
      startTime: toTimeInput(step.timestampStart, detail?.timeZone),
      durationHours: String(hours),
      durationMinutes: String(minutes),
      durationSeconds: String(seconds)
    });
    setTimelineError(null);
  };

  const removeTimelineStep = async (stepId: string) => {
    if (!db || !id) return;
    const confirmed = await confirm({
      title: "Delete timeline step?",
      message: "This timeline step will be permanently removed.",
      confirmLabel: "Delete",
      cancelLabel: "Keep step",
      tone: "danger"
    });
    if (!confirmed) return;

    try {
      setTimelineError(null);
      await deleteDoc(doc(db, "tailgateEvents", id, "schedule", stepId));
      if (editingTimelineId === stepId) {
        resetTimelineDraft();
      }
    } catch (deleteError) {
      console.error("Failed to delete timeline step", deleteError);
      setTimelineError("Unable to delete timeline step.");
    }
  };

  const toggleTimelinePublish = async () => {
    if (!db || !id || publishingTimeline) return;
    setPublishingTimeline(true);
    try {
      setTimelineError(null);
      await updateDoc(doc(db, "tailgateEvents", id), {
        schedulePublished: !(detail?.schedulePublished === true)
      });
    } catch (publishError) {
      console.error("Failed to update timeline publish status", publishError);
      setTimelineError("Unable to update publish status.");
    } finally {
      setPublishingTimeline(false);
    }
  };

  const enableTimelineForEvent = async () => {
    if (!db || !id || !detail || enablingTimeline) return;
    setEnablingTimeline(true);
    try {
      setTimelineError(null);
      await updateDoc(doc(db, "tailgateEvents", id), {
        timelineEnabled: true,
        schedulePublished: detail.schedulePublished === true,
        updatedAt: new Date()
      });
    } catch (enableError) {
      console.error("Failed to enable timeline", enableError);
      setTimelineError("Unable to enable schedule right now.");
    } finally {
      setEnablingTimeline(false);
    }
  };

  const removeDraftInvite = async (guestId: string) => {
    if (!db || !id || !canManageGuestInvites || guestInviteSaving) return;
    setGuestInviteSaving(true);
    setGuestInviteError(null);
    try {
      const eventRef = doc(db, "tailgateEvents", id);
      await runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(eventRef);
        const drafts = snapshot.data()?.draftInvitees;
        if (!Array.isArray(drafts)) return;
        transaction.update(eventRef, {
          draftInvitees: drafts.filter((guest) => guest.id !== guestId),
          updatedAt: serverTimestamp()
        });
      });
    } catch {
      setGuestInviteError("Unable to remove saved guest. Please try again.");
    } finally {
      setGuestInviteSaving(false);
    }
  };

  const sendDraftInvitations = async () => {
    if (!db || !id || !detail || !canManageGuestInvites || guestInviteSaving) return;
    const approved = await confirm({
      title: "Send invitations?",
      message: "Send RSVP invitations to the saved guests using their contact details? Guests without contact details will stay in the draft list.",
      confirmLabel: "Send invitations",
      cancelLabel: "Not yet"
    });
    if (!approved) return;
    setGuestInviteSaving(true);
    setGuestInviteError(null);
    try {
      const eventRef = doc(db, "tailgateEvents", id);
      const count = await runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(eventRef);
        if (!snapshot.exists()) throw new Error("Event not found");
        const data = snapshot.data();
        if (data.visibilityType !== "private" || data.cancelledAt ||
            ["cancelled", "canceled"].includes(String(data.status).toLowerCase())) {
          throw new Error("Event is not accepting invitations");
        }
        const drafts = Array.isArray(data.draftInvitees) ? data.draftInvitees : [];
        const attendees = Array.isArray(data.attendees) ? data.attendees : [];
        const sendable = drafts.filter((guest) => guest && (guest.phone || guest.email));
        const newGuests = sendable.filter((guest) => !attendees.some((existing) => existing.id === guest.id));
        if (!sendable.length) return 0;
        transaction.update(eventRef, {
          attendees: [...attendees, ...newGuests],
          draftInvitees: drafts.filter((guest) => !sendable.includes(guest)),
          updatedAt: serverTimestamp()
        });
        return newGuests.length;
      });
      setGuestInviteSuccess(count ? `${count} invitation${count === 1 ? "" : "s"} queued for delivery.` : "No new invitations to send. Add contact details to your saved guests.");
    } catch (error) {
      console.error("Failed to queue invitations", error);
      setGuestInviteError("Unable to send invitations. Your saved guests are still available; please try again.");
    } finally {
      setGuestInviteSaving(false);
    }
  };

  const addGuestInvite = async () => {
    if (!db || !id || !detail) {
      setGuestInviteError("Guest invites are unavailable right now.");
      return;
    }
    if (!canManageGuestInvites) {
      setGuestInviteError("Manual invites are only available for invite-only tailgates.");
      return;
    }

    const name = guestInviteDraft.name.trim();
    const phone = formatPhoneInput(guestInviteDraft.phone);
    const phoneDigits = toPhoneDigits(phone);
    const email = guestInviteDraft.email.trim().toLowerCase();

    if (!name) {
      setGuestInviteError("Guest name is required.");
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setGuestInviteError("Enter a valid email address.");
      return;
    }

    const duplicateExists = [...detail.attendees, ...(detail.draftInvitees ?? [])].some((attendee) => {
      if (attendee.status === "Host") return false;
      const attendeeName = attendee.name.trim().toLowerCase();
      const attendeeEmail = attendee.email?.trim().toLowerCase() ?? "";
      const attendeePhoneDigits = toPhoneDigits(attendee.phone ?? "");

      if (email && attendeeEmail && attendeeEmail === email) {
        return true;
      }
      if (phoneDigits && attendeePhoneDigits && attendeePhoneDigits === phoneDigits) {
        return true;
      }
      return !email && !phoneDigits && attendeeName === name.toLowerCase();
    });

    if (duplicateExists) {
      setGuestInviteError("That guest is already invited.");
      return;
    }

    const invitePayload: Record<string, unknown> = {
      id: createInviteIdentifier(),
      token: createInviteIdentifier(),
      name,
      status: "Pending",
      invitedAt: new Date().toISOString()
    };
    if (phoneDigits.length > 0) {
      invitePayload.phone = phone;
    }
    if (email) {
      invitePayload.email = email;
    }

    setGuestInviteSaving(true);
    setGuestInviteError(null);
    try {
      await updateDoc(doc(db, "tailgateEvents", id), {
        [detail.inviteDeliveryMode === "manual" ? "draftInvitees" : "attendees"]: arrayUnion(invitePayload),
        updatedAt: new Date()
      });
      setGuestInviteDraft({
        name: "",
        phone: "",
        email: ""
      });
      setGuestInviteSuccess(detail.inviteDeliveryMode === "manual" ? "Guest saved. Send invitations when you’re ready." : "Guest invited.");
    } catch (inviteError) {
      console.error("Failed to add guest invite", inviteError);
      setGuestInviteError("Unable to invite guest. Please try again.");
    } finally {
      setGuestInviteSaving(false);
    }
  };

  const openHostBroadcastComposer = () => {
    setIsHostBroadcastComposerOpen(true);
    setHostBroadcastFeedback(null);
  };

  const closeHostBroadcastComposer = () => {
    setIsHostBroadcastComposerOpen(false);
    setHostBroadcastFeedback(null);
  };

  const handleHostBroadcastMessageChange = (
    event: React.ChangeEvent<HTMLTextAreaElement>
  ) => {
    const nextValue = event.target.value.slice(0, MAX_HOST_BROADCAST_MESSAGE_LENGTH);
    setHostBroadcastMessage(nextValue);
    if (hostBroadcastFeedback) {
      setHostBroadcastFeedback(null);
    }
  };

  const handleContactHostMessageChange = (
    event: React.ChangeEvent<HTMLTextAreaElement>
  ) => {
    const nextValue = event.target.value.slice(0, MAX_CONTACT_HOST_MESSAGE_LENGTH);
    setContactHostMessage(nextValue);
    if (contactHostFeedback) {
      setContactHostFeedback(null);
    }
  };

  const openContactHostComposer = () => {
    setIsContactHostComposerOpen(true);
    setContactHostFeedback(null);
  };

  const closeContactHostComposer = () => {
    setIsContactHostComposerOpen(false);
    setContactHostFeedback(null);
    setContactHostMessage("");
  };

  const sendHostBroadcastMessage = async () => {
    if (!detail) return;
    if (!isHostUser) {
      setHostBroadcastFeedback({
        tone: "error",
        text: "Only the host or a co-host can message attendees."
      });
      return;
    }

    const message = hostBroadcastMessage.trim();
    if (!message) {
      setHostBroadcastFeedback({
        tone: "error",
        text: "Enter a message before sending."
      });
      return;
    }
    if (message.length > MAX_HOST_BROADCAST_MESSAGE_LENGTH) {
      setHostBroadcastFeedback({
        tone: "error",
        text: `Message cannot exceed ${MAX_HOST_BROADCAST_MESSAGE_LENGTH} characters.`
      });
      return;
    }
    if (!sendHostTextToAttendees) {
      setHostBroadcastFeedback({
        tone: "error",
        text: "Messaging is unavailable right now."
      });
      return;
    }

    setHostBroadcastSending(true);
    setHostBroadcastFeedback(null);
    try {
      const result = await sendHostTextToAttendees({
        eventId: detail.id,
        message
      });
      const response = (result.data ?? {}) as HostTextToAttendeesResponse;
      const toCount = (value: unknown) => {
        const numeric = coerceNumber(value);
        if (typeof numeric !== "number" || numeric < 0) return 0;
        return Math.floor(numeric);
      };

      const attemptedCount = toCount(response.attemptedCount);
      const sentCount = toCount(response.sentCount);
      const failedCount = toCount(response.failedCount);
      const successfulPhonesCount = Array.isArray(response.successfulPhones)
        ? response.successfulPhones.filter(
            (phone): phone is string => typeof phone === "string" && phone.trim().length > 0
          ).length
        : 0;
      const sentTotal = sentCount > 0 ? sentCount : successfulPhonesCount;
      const attemptedTotal =
        attemptedCount > 0 ? attemptedCount : Math.max(sentTotal + failedCount, sentTotal);

      if (attemptedTotal === 0) {
        setHostBroadcastFeedback({
          tone: "info",
          text: "No attendee phone numbers were eligible for SMS."
        });
        setHostBroadcastMessage("");
        return;
      }

      if (sentTotal > 0 && failedCount > 0) {
        setHostBroadcastFeedback({
          tone: "success",
          text: `Sent ${sentTotal} of ${attemptedTotal} attendee texts.`
        });
        setHostBroadcastMessage("");
        return;
      }

      if (sentTotal > 0) {
        setHostBroadcastFeedback({
          tone: "success",
          text: `Message sent to ${sentTotal} attendee${sentTotal === 1 ? "" : "s"}.`
        });
        setHostBroadcastMessage("");
        return;
      }

      setHostBroadcastFeedback({
        tone: "error",
        text: "Unable to send texts right now. Please try again."
      });
    } catch (sendFailure) {
      const errorCode =
        typeof sendFailure === "object" &&
        sendFailure !== null &&
        "code" in sendFailure &&
        typeof sendFailure.code === "string"
          ? sendFailure.code
          : "";
      const errorMessage = sendFailure instanceof Error ? sendFailure.message : "";
      const combinedError = `${errorCode} ${errorMessage}`.toLowerCase();

      if (
        combinedError.includes("permission-denied") ||
        combinedError.includes("unauthenticated") ||
        combinedError.includes("not_authorized") ||
        combinedError.includes("not-host") ||
        combinedError.includes("only the event host")
      ) {
        setHostBroadcastFeedback({
          tone: "error",
          text: "Only the host or a co-host can message attendees."
        });
      } else if (
        combinedError.includes("invalid-argument") ||
        combinedError.includes("message") ||
        combinedError.includes("eventid")
      ) {
        setHostBroadcastFeedback({
          tone: "error",
          text: "Please check your message and try again."
        });
      } else {
        setHostBroadcastFeedback({
          tone: "error",
          text: "Unable to send attendee text right now."
        });
      }
    } finally {
      setHostBroadcastSending(false);
    }
  };

  const addCoHostByPhone = async () => {
    if (!detail) return;
    if (!isEventHost) {
      setCoHostFeedback({
        tone: "error",
        text: "Only the host can manage co-hosts."
      });
      return;
    }
    if (!addTailgateCoHost) {
      setCoHostFeedback({
        tone: "error",
        text: "Co-host tools are unavailable in this environment."
      });
      return;
    }

    const phone = formatPhoneInput(coHostPhoneDraft);
    const digits = toPhoneDigits(phone);
    if (digits.length !== 10) {
      setCoHostFeedback({
        tone: "error",
        text: "Enter a valid 10-digit phone number."
      });
      return;
    }

    setCoHostMutation({ id: digits, action: "add" });
    setCoHostFeedback(null);
    try {
      const result = await addTailgateCoHost({
        tailgateId: detail.id,
        phoneNumber: phone
      });
      const response = (result.data ?? {}) as {
        accountLinked?: boolean;
        textSent?: boolean;
      };
      setCoHostPhoneDraft("");
      setCoHostFeedback({
        tone: "success",
        text: response.accountLinked
          ? response.textSent === false
            ? "Co-host added. Text delivery was unavailable."
            : "Co-host added and text sent."
          : response.textSent === false
          ? "Pending co-host added. They need a TailgateTime account on this number."
          : "Co-host text sent. They need a TailgateTime account on this number to access tools."
      });
    } catch (error) {
      const message = errorMessageValue(error);
      if (message.includes("not_authorized")) {
        setCoHostFeedback({ tone: "error", text: "Only the host can manage co-hosts." });
      } else if (message.includes("invalid_phone")) {
        setCoHostFeedback({ tone: "error", text: "Enter a valid 10-digit phone number." });
      } else if (message.includes("invalid_cohost")) {
        setCoHostFeedback({ tone: "error", text: "You can't add the host as a co-host." });
      } else if (message.includes("cohost_exists")) {
        setCoHostFeedback({ tone: "error", text: "That co-host is already added." });
      } else {
        setCoHostFeedback({ tone: "error", text: "Unable to add co-host right now." });
      }
    } finally {
      setCoHostMutation(null);
    }
  };

  const removeCoHostEntry = async (params: { userId?: string; phoneNumber?: string }) => {
    if (!detail) return;
    if (!isEventHost) {
      setCoHostFeedback({
        tone: "error",
        text: "Only the host can manage co-hosts."
      });
      return;
    }
    if (!removeTailgateCoHost) {
      setCoHostFeedback({
        tone: "error",
        text: "Co-host tools are unavailable in this environment."
      });
      return;
    }

    const mutationId = params.userId ?? params.phoneNumber ?? "";
    if (!mutationId) {
      return;
    }

    setCoHostMutation({ id: mutationId, action: "remove" });
    setCoHostFeedback(null);
    try {
      await removeTailgateCoHost({
        tailgateId: detail.id,
        ...(params.userId ? { coHostUserId: params.userId } : {}),
        ...(params.phoneNumber ? { phoneNumber: params.phoneNumber } : {})
      });
      setCoHostFeedback({
        tone: "success",
        text: params.userId ? "Co-host removed." : "Pending co-host removed."
      });
    } catch (error) {
      const message = errorMessageValue(error);
      if (message.includes("not_authorized")) {
        setCoHostFeedback({ tone: "error", text: "Only the host can manage co-hosts." });
      } else {
        setCoHostFeedback({ tone: "error", text: "Unable to remove co-host right now." });
      }
    } finally {
      setCoHostMutation(null);
    }
  };

  const submitContactHostMessage = async () => {
    if (!detail) return;
    if (!user?.uid) {
      setContactHostFeedback({
        tone: "error",
        text: "Sign in to contact the host."
      });
      return;
    }
    if (!canContactHost) {
      setContactHostFeedback({
        tone: "error",
        text:
          detail.visibilityType === "private"
            ? "Only invited guests can contact this host."
            : "Contacting this host is unavailable."
      });
      return;
    }

    const message = contactHostMessage.trim();
    if (message.length < 10) {
      setContactHostFeedback({
        tone: "error",
        text: "Enter a message with a little more detail before sending."
      });
      return;
    }
    if (message.length > MAX_CONTACT_HOST_MESSAGE_LENGTH) {
      setContactHostFeedback({
        tone: "error",
        text: `Message cannot exceed ${MAX_CONTACT_HOST_MESSAGE_LENGTH} characters.`
      });
      return;
    }
    if (!contactEventHost) {
      setContactHostFeedback({
        tone: "error",
        text: "Host email is unavailable in this environment."
      });
      return;
    }

    setContactHostSending(true);
    setContactHostFeedback(null);
    try {
      const result = await contactEventHost({
        eventId: detail.id,
        message
      });
      const response = (result.data ?? {}) as ContactEventHostResponse;
      setIsContactHostComposerOpen(false);
      setContactHostFeedback({
        tone: "success",
        text: `Email sent to ${response.hostName || hostDisplayName}.`
      });
      setContactHostMessage("");
    } catch (error) {
      const messageText =
        error instanceof Error && error.message
          ? error.message
          : "Unable to contact the host right now.";
      setContactHostFeedback({
        tone: "error",
        text: messageText
      });
    } finally {
      setContactHostSending(false);
    }
  };

  const cancelConfirmationMessage = isPaidTailgate
    ? "Are you sure you want to cancel this paid tailgate?"
    : "Are you sure you want to cancel this tailgate?";
  const canCancelTailgate = !hasEventStarted && status !== "cancelled" && !cancelTailgateSubmitting;

  const cancelTailgateModal =
    isHostUser && detail && isCancelTailgateModalOpen ? (
      <div className="create-wizard-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="cancel-event-heading">
        <div className="create-wizard-modal tailgate-details-cancel-modal">
          <div className="create-wizard-modal-header">
            <h3 id="cancel-event-heading">Cancel tailgate?</h3>
            <button
              type="button"
              className="ghost-button"
              onClick={closeCancelTailgateModal}
              disabled={cancelTailgateSubmitting}
            >
              Close
            </button>
          </div>
          <p className="tailgate-details-cancel-modal-copy">{cancelConfirmationMessage}</p>
          <div className="create-wizard-payout-actions">
            <button
              type="button"
              className="primary-button"
              onClick={() => void cancelTailgate()}
              disabled={!canCancelTailgate}
            >
              {cancelTailgateSubmitting ? "Cancelling..." : "Confirm cancel"}
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={closeCancelTailgateModal}
              disabled={cancelTailgateSubmitting}
            >
              Keep event
            </button>
          </div>
        </div>
      </div>
    ) : null;

  const inlineEditPaidTicketTypesFields =
    detail?.visibilityType === "open_paid" ? (
      <div className="tailgate-details-inline-ticket-editor">
        <div className="tailgate-details-inline-ticket-editor-header">
          <div>
            <span className="input-label">Ticket types</span>
            <p className="tailgate-details-ticket-copy tailgate-details-ticket-copy-secondary">
              Existing paid events without named tiers are treated as General Admission until you
              rename them.
            </p>
          </div>
          <span className="tailgate-details-inline-ticket-count">
            {activeInlineEditTicketTypes.length} / {MAX_TICKET_TYPES}
          </span>
        </div>
        <div className="tailgate-details-inline-ticket-list">
          {activeInlineEditTicketTypes.map((ticketType, index) => (
            <div key={ticketType.id} className="tailgate-details-inline-ticket-card">
              <div className="tailgate-details-inline-ticket-card-header">
                <div>
                  <strong>
                    {ticketType.name.trim() ? ticketType.name.trim() : `Ticket type ${index + 1}`}
                  </strong>
                  <span>Guests will see this option during checkout.</span>
                </div>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => removeInlineEditTicketType(ticketType.id)}
                  disabled={activeInlineEditTicketTypes.length <= 1 || inlineEditSaving}
                >
                  Remove
                </button>
              </div>
              <div className="tailgate-details-inline-ticket-grid">
                <label className="input-group">
                  <span className="input-label">Ticket type name</span>
                  <input
                    className="text-input"
                    value={ticketType.name}
                    onChange={(event) =>
                      updateInlineEditTicketType(ticketType.id, {
                        name: limitTicketTypeNameInput(event.target.value)
                      })
                    }
                    placeholder="General Admission, VIP, Parking Pass..."
                  />
                </label>
                <label className="input-group">
                  <span className="input-label">Price (USD)</span>
                  <input
                    className="text-input"
                    value={ticketType.price}
                    onChange={(event) =>
                      updateInlineEditTicketType(ticketType.id, {
                        price: event.target.value.replace(/[^0-9.]/g, "")
                      })
                    }
                    placeholder="20.00"
                    inputMode="decimal"
                  />
                </label>
                <label className="input-group tailgate-details-inline-ticket-grid-span">
                  <span className="input-label">Description</span>
                  <textarea
                    className="text-input tailgate-details-inline-ticket-description"
                    value={ticketType.description}
                    onChange={(event) =>
                      updateInlineEditTicketType(ticketType.id, {
                        description: limitTicketTypeDescriptionInput(event.target.value)
                      })
                    }
                    placeholder="Tell guests what this ticket includes."
                  />
                </label>
                <label className="input-group">
                  <span className="input-label">Capacity (optional)</span>
                  <input
                    className="text-input"
                    value={ticketType.quantityAvailable}
                    onChange={(event) =>
                      updateInlineEditTicketType(ticketType.id, {
                        quantityAvailable: event.target.value.replace(/\D/g, "")
                      })
                    }
                    placeholder="50"
                    inputMode="numeric"
                  />
                </label>
              </div>
            </div>
          ))}
        </div>
        <button
          type="button"
          className="secondary-button tailgate-details-inline-ticket-add"
          onClick={addInlineEditTicketType}
          disabled={activeInlineEditTicketTypes.length >= MAX_TICKET_TYPES || inlineEditSaving}
        >
          {activeInlineEditTicketTypes.length >= MAX_TICKET_TYPES
            ? "Ticket type limit reached"
            : "Add ticket type"}
        </button>
        {inlineEditCapacitySummary ? (
          <p className="tailgate-details-ticket-copy tailgate-details-ticket-copy-secondary">
            {inlineEditCapacitySummary}
          </p>
        ) : null}
      </div>
    ) : null;

  const pageContent = loading ? (
        <section className="tailgate-details-stack">
          <div className="tailgate-card skeleton" />
          <div className="tailgate-card skeleton" />
        </section>
      ) : error ? (
        <section className="error-banner">{error}</section>
      ) : !detail ? (
        <section className="empty-state">
          <p>Tailgate {id} was not found.</p>
        </section>
      ) : (
        <section
          className={`season-event tailgate-details-stack${isHostUser ? " tailgate-host-command-layout" : ""}${
            showTicketPurchase &&
            Boolean(selectedTicketType) &&
            !isSoldOut &&
            !isTicketSalesClosed
              ? " has-sticky-cart"
              : ""
          }${!isHostUser ? " tailgate-details-guest-view" : ""}${
            !isHostUser ? " has-cover" : ""
          }`}
        >
          {checkoutResult === "success" ? (
            <section
              className={`tailgate-details-checkout-banner${
                checkoutPurchaseStatus === "confirmed"
                  ? " success"
                  : checkoutPurchaseStatus === "failed" ||
                    checkoutPurchaseStatus === "expired" ||
                    checkoutPurchaseStatus === "cancelled" ||
                    checkoutPurchaseStatus === "refunded"
                  ? " cancel-feedback-error"
                  : ""
              }`}
            >
              {checkoutPurchaseStatus === "confirmed"
                ? "Purchase confirmed. Your tickets are ready."
                : checkoutPurchaseStatus === "failed"
                ? "Payment failed before ticket confirmation. Please try again."
                : checkoutPurchaseStatus === "expired"
                ? "Checkout expired before payment completed."
                : checkoutPurchaseStatus === "cancelled"
                ? "This purchase was cancelled."
                : checkoutPurchaseStatus === "refunded"
                ? "This purchase is no longer active."
                : checkoutPurchaseLoading
                ? "Processing payment and confirming your tickets..."
                : "Payment received. Ticket confirmation may take a moment."}
            </section>
          ) : checkoutResult === "cancel" ? (
            <section className="tailgate-details-checkout-banner">
              Checkout was canceled. You can try again whenever you're ready.
            </section>
          ) : null}
          {cancelTailgateFeedback ? (
            <section
              className={`tailgate-details-checkout-banner cancel-feedback${
                cancelTailgateFeedback.tone === "success"
                  ? " cancel-feedback-success"
                  : " cancel-feedback-error"
              }`}
            >
              {cancelTailgateFeedback.text}
            </section>
          ) : null}
          {!isHostUser && !activeCoverImageUrl ? (
            <div className="tailgate-details-card tailgate-details-carousel-card season-cover" aria-hidden="true">
              <img src="/images/discover-community.jpg" alt="" />
            </div>
          ) : null}
          {activeCoverImageUrl ? (
            <article
              className={`tailgate-details-card tailgate-details-carousel-card${
                isHostUser ? " tailgate-host-dashboard-card tailgate-host-media-card tailgate-host-full-span" : ""
              }`}
            >
              <div className="tailgate-details-carousel-header">
                <h2>Event Photos</h2>
                <span>
                  {safeCoverIndex + 1} / {coverImageUrls.length}
                </span>
              </div>
              <div className="tailgate-details-carousel-viewport">
                {showActiveCoverImageLoading ? (
                  <span className="tailgate-details-carousel-image-loading" aria-hidden="true">
                    <span className="tailgate-details-carousel-image-spinner" />
                  </span>
                ) : null}
                {hasActiveCoverImageLoadError && !isRecoveringActiveCoverImage ? (
                  <span className="tailgate-details-carousel-image-fallback">
                    Image unavailable.{" "}
                    <a
                      href={activeCoverImageErrorUrl ?? activeCoverImageUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open image
                    </a>
                  </span>
                ) : null}
                <img
                  className={`tailgate-details-carousel-image${
                    showActiveCoverImageLoading ? " is-loading" : ""
                  }`}
                  src={activeCoverImageUrl}
                  alt={`${detail.eventName} cover`}
                  loading="lazy"
                  onLoad={() => {
                    if (!activeCoverImageRaw) return;
                    const normalizedRaw = activeCoverImageRaw.trim();
                    setRecoveringCoverImageByRaw((previous) => {
                      const next = { ...previous };
                      delete next[activeCoverImageRaw];
                      delete next[normalizedRaw];
                      return next;
                    });
                    if (activeCoverImageLoadingKey) {
                      setLoadedCoverImagesByKey((previous) => {
                        if (previous[activeCoverImageLoadingKey]) return previous;
                        return { ...previous, [activeCoverImageLoadingKey]: true };
                      });
                    }
                    setCoverImageLoadErrorsByRaw((previous) => {
                      const next = { ...previous };
                      delete next[activeCoverImageRaw];
                      delete next[normalizedRaw];
                      return next;
                    });
                  }}
                  onError={() => {
                    if (!activeCoverImageRaw || !activeCoverImageUrl) return;
                    handleActiveCoverImageError(activeCoverImageRaw, activeCoverImageUrl);
                  }}
                />
                {hasMultipleCoverImages ? (
                  <>
                    <button
                      type="button"
                      className="tailgate-details-carousel-nav prev"
                      onClick={goToPreviousCoverImage}
                      aria-label="Previous photo"
                    >
                      ‹
                    </button>
                    <button
                      type="button"
                      className="tailgate-details-carousel-nav next"
                      onClick={goToNextCoverImage}
                      aria-label="Next photo"
                    >
                      ›
                    </button>
                    <div className="tailgate-details-carousel-dots" role="tablist" aria-label="Photo selector">
                      {coverImageUrls.map((url, index) => (
                        <button
                          key={`${url}-${index}`}
                          type="button"
                          className={`tailgate-details-carousel-dot${
                            safeCoverIndex === index ? " is-active" : ""
                          }`}
                          onClick={() => setActiveCoverIndex(index)}
                          aria-label={`View photo ${index + 1}`}
                          aria-selected={safeCoverIndex === index}
                        />
                      ))}
                    </div>
                  </>
                ) : null}
              </div>
            </article>
          ) : null}

          {isHostUser ? (
            <article
              className="tailgate-details-hero tailgate-command-center"
              ref={eventSnapshotSectionRef}
            >
              <div className="tailgate-command-center-top">
                <section className="tailgate-command-panel tailgate-command-center-overview">
                  <div className="tailgate-details-hero-top">
                    <div>
                      <p className="tailgate-details-eyebrow">Event command center</p>
                      <p className="tailgate-details-subtitle">
                        <IconCalendar size={18} aria-hidden="true" />
                        <span>{formatDateTimeRange(detail.startDateTime, detail.endDateTime, detail.timeZone)}</span>
                      </p>
                      <h2>{detail.eventName}</h2>
                    </div>
                    <div className="tailgate-details-status-wrap">
                      <span className="chip chip-outline">
                        {getVisibilityLabel(detail.visibilityType)}
                      </span>
                      {status ? <span className={`chip chip-status chip-${status}`}>{status}</span> : null}
                    </div>
                  </div>
                  <p className="tailgate-details-meta">
                    <IconLocation size={18} aria-hidden="true" />
                    <span>{locationLabel}</span>
                  </p>
                  <div className="tailgate-details-hero-utility-row">
                    <div className="tailgate-details-hero-host">
                      <IconUser size={18} aria-hidden="true" />
                      <span>Hosted by {hostDisplayName}</span>
                    </div>
                    {canManageGuestInvites ? (
                      <div className="season-guest-actions">
                        <button type="button" className="secondary-button" onClick={scrollToAttendees}>
                          <IconUser aria-hidden="true" /> Guest list
                        </button>
                        <button type="button" className="primary-button" onClick={scrollToInvites}>
                          <IconMessage aria-hidden="true" /> Invite guests
                        </button>
                      </div>
                    ) : null}
                    <div className="tailgate-command-utility-actions">
                      {canOpenMaps ? (
                        <button className="secondary-button" onClick={openMaps}>
                          Open maps
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => navigate(`/tailgates/${detail.id}/feed`)}
                      >
                        Open feed
                      </button>
                      <button type="button" className="secondary-button" onClick={copyEventShareLink}>
                        Copy share link
                      </button>
                      {detail.visibilityType === "open_free" || detail.visibilityType === "open_paid" ? (
                        <button
                          type="button"
                          className="primary-button"
                          onClick={() => navigate(`/tailgates/${detail.id}/promote`)}
                        >
                          Share Event
                        </button>
                      ) : null}
                    </div>
                  </div>
                </section>

                <aside className="tailgate-command-panel tailgate-command-center-stats">
                  <h3>{canManageGuestInvites ? "Guest overview" : detail.visibilityType === "open_paid" ? "Ticket sales" : "Attendance"}</h3>
                  <div className="tailgate-details-metric-grid">
                    {detail.visibilityType === "open_paid" ? (
                      <>
                        <div className="tailgate-details-metric-card">
                          <p>Tickets Sold</p>
                          <strong>{ticketsSold}</strong>
                        </div>
                        <div className="tailgate-details-metric-card">
                          <p>Checked In</p>
                          <strong>{checkedInCountForHost ?? "--"}</strong>
                        </div>
                        <div className="tailgate-details-metric-card">
                          <p>Gross Revenue</p>
                          <strong>{formatCurrencyFromCents(payout.gross)}</strong>
                        </div>
                        <div className="tailgate-details-metric-card">
                          <p>Est. Payout</p>
                          <strong>{formatCurrencyFromCents(payout.payout)}</strong>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="tailgate-details-metric-card">
                          <p>Invited</p>
                          <strong>{attendeeCounts.totalHeadcount}</strong>
                        </div>
                        <div className="tailgate-details-metric-card">
                          <p>Going</p>
                          <strong>{attendeeCounts.goingHeadcount}</strong>
                        </div>
                        <div className="tailgate-details-metric-card">
                          <p>Pending</p>
                          <strong>{attendeeCounts.pending}</strong>
                        </div>
                        <div className="tailgate-details-metric-card">
                          <p>Not Going</p>
                          <strong>{attendeeCounts.notGoing}</strong>
                        </div>
                      </>
                    )}
                  </div>
                  <div className="tailgate-command-status-row">
                    <span className="chip chip-outline">
                      {timelineEnabledForEvent
                        ? detail.schedulePublished
                          ? "Schedule live"
                          : "Schedule drafted"
                        : "Schedule off"}
                    </span>
                    <span className="chip chip-outline">
                      {hasExactPin ? "Live pin shared" : canOpenMaps ? "Venue mapped" : "No live pin"}
                    </span>
                  </div>
                  {canShowWhosComingSection ? (
                    <div className="tailgate-command-guest-preview">
                      <div className="tailgate-command-guest-preview-header">
                        <div>
                          <strong>{attendeeSummaryLabel}</strong>
                        </div>
                        <button type="button" className="link-button" onClick={scrollToAttendees}>
                          View all
                        </button>
                      </div>
                      <div className="tailgate-command-guest-preview-list">
                        {detail.attendees.filter((attendee) => attendee.status !== "Host").length > 0 ? (
                          detail.attendees
                            .filter((attendee) => attendee.status !== "Host")
                            .slice(0, 3)
                            .map((attendee) => {
                              const meta = attendeeStatusMeta[attendee.status];
                              return (
                                <div className="tailgate-command-guest-preview-row" key={attendee.id}>
                                  <span className="tailgate-command-guest-preview-avatar" aria-hidden="true">
                                    {guestInitials(attendee.name)}
                                  </span>
                                  <span>{attendee.name}</span>
                                  <span className={`chip ${meta.className}`}>{meta.label}</span>
                                </div>
                              );
                            })
                        ) : (
                          <p className="meta-muted">No guests have been invited yet.</p>
                        )}
                      </div>
                    </div>
                  ) : null}
                </aside>
              </div>

              <div className="tailgate-command-center-grid">
                <section className="tailgate-command-panel">
                  <div className="section-header">
                    <div>
                      <h2>Run The Event</h2>
                      <p className="section-subtitle">
                        Manage your tailgate and stay in touch with guests.
                      </p>
                    </div>
                  </div>
                  <div className="tailgate-command-action-grid">
                    <button
                      type="button"
                      className="tailgate-command-action-card is-primary"
                      onClick={() => openInlineEventEditor(true)}
                      disabled={!db || !canEditCancelledEvent}
                    >
                      <span className="tailgate-command-action-icon" aria-hidden="true">
                        <IconSpark size={16} />
                      </span>
                      <span className="tailgate-command-action-copy">
                        <strong>{isInlineEditing ? "Editing event" : "Edit event"}</strong>
                        <small>Details, date and time</small>
                      </span>
                    </button>
                    {isEventHost ? (
                      <button
                        type="button"
                        className="tailgate-command-action-card"
                        onClick={() => void copyTailgateEvent()}
                        disabled={!db || copyEventSaving}
                      >
                        <span className="tailgate-command-action-icon" aria-hidden="true">
                          <IconCopy size={16} />
                        </span>
                        <span className="tailgate-command-action-copy">
                          <strong>{copyEventSaving ? "Copying event..." : "Copy event"}</strong>
                          <small>Reuse this setup for another event</small>
                        </span>
                      </button>
                    ) : null}
                    {detail.visibilityType === "open_paid" ? (
                      <button
                        type="button"
                        className="tailgate-command-action-card"
                        onClick={() => navigate(`/tailgates/${detail.id}/checkin`)}
                        disabled={!canOpenCheckIn}
                      >
                        <span className="tailgate-command-action-icon" aria-hidden="true">
                          <IconCheckin size={16} />
                        </span>
                        <span className="tailgate-command-action-copy">
                          <strong>Check-in</strong>
                          <small>Verify guest tickets</small>
                        </span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="tailgate-command-action-card"
                      onClick={() => {
                        if (!timelineEnabledForEvent) {
                          void enableTimelineForEvent();
                          return;
                        }
                        scrollToTimeline();
                      }}
                      disabled={enablingTimeline}
                    >
                      <span className="tailgate-command-action-icon" aria-hidden="true">
                        <IconCalendar size={16} />
                      </span>
                      <span className="tailgate-command-action-copy">
                        <strong>
                          {timelineEnabledForEvent
                            ? detail.schedulePublished
                              ? "Edit schedule"
                              : "Build schedule"
                            : enablingTimeline
                            ? "Adding schedule..."
                            : "Add schedule"}
                        </strong>
                        <small>Set the timeline for game day</small>
                      </span>
                    </button>
                    {detail.visibilityType === "private" ? (
                      <button
                        type="button"
                        className="tailgate-command-action-card"
                        onClick={() => {
                          if (hasSavedQuiz) {
                            scrollToQuiz();
                            return;
                          }
                          setShowQuizEditor(true);
                        }}
                      >
                        <span className="tailgate-command-action-icon" aria-hidden="true">
                          <IconDashboard size={16} />
                        </span>
                        <span className="tailgate-command-action-copy">
                          <strong>{hasSavedQuiz ? "Edit quiz" : "Add quiz"}</strong>
                          <small>Set up trivia for your guests</small>
                        </span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="tailgate-command-action-card"
                      onClick={() => navigate(`/tailgates/${detail.id}/feed`)}
                    >
                      <span className="tailgate-command-action-icon" aria-hidden="true">
                        <IconDashboard size={16} />
                      </span>
                      <span className="tailgate-command-action-copy">
                        <strong>Event feed</strong>
                        <small>Share updates and photos</small>
                      </span>
                    </button>
                    {isHostUser ? (
                      <button
                        type="button"
                        className={`tailgate-command-action-card${
                          isHostBroadcastComposerOpen ? " is-primary" : ""
                        }`}
                        onClick={
                          isHostBroadcastComposerOpen
                            ? closeHostBroadcastComposer
                            : openHostBroadcastComposer
                        }
                      >
                        <span className="tailgate-command-action-icon" aria-hidden="true">
                          <IconMessage size={16} />
                        </span>
                        <span className="tailgate-command-action-copy">
                          <strong>
                            {isHostBroadcastComposerOpen
                              ? "Close message composer"
                              : "Message attendees"}
                          </strong>
                          <small>Text everyone attending</small>
                        </span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="tailgate-command-action-card"
                      onClick={dropLocationPin}
                      disabled={pinning}
                    >
                      <span className="tailgate-command-action-icon" aria-hidden="true">
                        <IconLocation size={16} />
                      </span>
                      <span className="tailgate-command-action-copy">
                        <strong>{pinning ? "Dropping pin..." : "Pin location"}</strong>
                        <small>Share your current location</small>
                      </span>
                    </button>
                  </div>
                  {copyEventFeedback?.tone === "error" ? (
                    <p className="tailgate-details-ticket-error">{copyEventFeedback.text}</p>
                  ) : null}
                  {isHostUser && isHostBroadcastComposerOpen ? (
                    <div className="tailgate-details-host-broadcast tailgate-details-host-contact">
                      <label className="input-group" htmlFor="host-broadcast-message">
                        <span className="input-label">Text attendees</span>
                        <textarea
                          id="host-broadcast-message"
                          className="text-input tailgate-details-host-broadcast-input"
                          value={hostBroadcastMessage}
                          onChange={handleHostBroadcastMessageChange}
                          maxLength={MAX_HOST_BROADCAST_MESSAGE_LENGTH}
                          placeholder="Example: We moved to Lot C near Gate 4. See you soon."
                          rows={4}
                        />
                      </label>
                      <div className="tailgate-details-host-broadcast-actions">
                        <p className="tailgate-details-host-broadcast-counter">
                          {hostBroadcastCharacterCount}/{MAX_HOST_BROADCAST_MESSAGE_LENGTH}
                        </p>
                        <div className="tailgate-details-inline-editor-actions">
                          <button
                            type="button"
                            className="secondary-button"
                            onClick={closeHostBroadcastComposer}
                            disabled={hostBroadcastSending}
                          >
                            Close
                          </button>
                          <button
                            type="button"
                            className="primary-button"
                            onClick={() => void sendHostBroadcastMessage()}
                            disabled={!canSendHostBroadcast}
                          >
                            {hostBroadcastSending ? "Sending..." : "Send text"}
                          </button>
                        </div>
                      </div>
                      {!sendHostTextToAttendees ? (
                        <p className="tailgate-details-ticket-error">
                          Messaging is unavailable in this environment.
                        </p>
                      ) : null}
                      {hostBroadcastFeedback?.tone === "success" ? (
                        <p className="tailgate-details-inline-editor-success">
                          {hostBroadcastFeedback.text}
                        </p>
                      ) : null}
                      {hostBroadcastFeedback?.tone === "info" ? (
                        <p className="meta-muted">{hostBroadcastFeedback.text}</p>
                      ) : null}
                      {hostBroadcastFeedback?.tone === "error" ? (
                        <p className="tailgate-details-ticket-error">{hostBroadcastFeedback.text}</p>
                      ) : null}
                    </div>
                  ) : null}
                  {canManageCoHosts || activeCoHostIds.length > 0 || pendingCoHostInvites.length > 0 ? (
                    <details className="tailgate-command-subsection tailgate-command-cohost-details" open>
                      <summary className="tailgate-command-cohost-header">
                        <div>
                          <h3>Co-hosts</h3>
                          <p>
                            {activeCoHostIds.length > 0 || pendingCoHostInvites.length > 0
                              ? `${activeCoHostIds.length} active${
                                  pendingCoHostInvites.length > 0
                                    ? ` · ${pendingCoHostInvites.length} pending`
                                    : ""
                                }`
                              : "No co-hosts yet"}
                          </p>
                        </div>
                        <span className="tailgate-command-cohost-disclosure">Manage</span>
                      </summary>
                      {activeCoHostIds.length === 0 && pendingCoHostInvites.length === 0 ? (
                        <p className="tailgate-command-cohost-empty">
                          {detail.visibilityType === "private"
                            ? "Add co-hosts by phone so they can help manage invites, the guest list, and the event."
                            : "Add co-hosts by phone so they can help manage the event and check in tickets."}
                        </p>
                      ) : null}
                      {activeCoHostIds.length > 0 ? (
                        <div className="tailgate-command-cohost-list">
                          {activeCoHostIds.map((uid) => {
                            const profile = coHostProfiles[uid];
                            const displayName = profile?.displayName?.trim() || "Co-host";
                            return (
                              <div key={uid} className="tailgate-command-cohost-row">
                                <div className="tailgate-command-cohost-avatar" aria-hidden="true">
                                  {displayName.charAt(0).toUpperCase()}
                                </div>
                                <div className="tailgate-command-cohost-copy">
                                  <strong>{displayName}</strong>
                                  <span>{profile?.phone?.trim() || "TailgateTime account linked"}</span>
                                </div>
                                {canManageCoHosts ? (
                                  <button
                                    type="button"
                                    className="tailgate-command-cohost-remove"
                                    onClick={() => void removeCoHostEntry({ userId: uid })}
                                    disabled={
                                      coHostMutation?.id === uid &&
                                      coHostMutation.action === "remove"
                                    }
                                  >
                                    {coHostMutation?.id === uid &&
                                    coHostMutation.action === "remove"
                                      ? "Removing..."
                                      : "Remove"}
                                  </button>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                      {pendingCoHostInvites.length > 0 ? (
                        <div className="tailgate-command-cohost-list">
                          {pendingCoHostInvites.map((invite) => (
                            <div
                              key={invite.phoneNumberCanonical}
                              className="tailgate-command-cohost-row is-pending"
                            >
                              <div className="tailgate-command-cohost-avatar" aria-hidden="true">
                                ?
                              </div>
                              <div className="tailgate-command-cohost-copy">
                                <strong>
                                  {invite.phoneNumberDisplay ||
                                    formatPhoneInput(invite.phoneNumberCanonical)}
                                </strong>
                                <span>
                                  Create a TailgateTime account with this phone number to get
                                  access.
                                </span>
                              </div>
                              {canManageCoHosts ? (
                                <button
                                  type="button"
                                  className="tailgate-command-cohost-remove"
                                  onClick={() =>
                                    void removeCoHostEntry({
                                      phoneNumber: invite.phoneNumberCanonical
                                    })
                                  }
                                  disabled={
                                    coHostMutation?.id === invite.phoneNumberCanonical &&
                                    coHostMutation.action === "remove"
                                  }
                                >
                                  {coHostMutation?.id === invite.phoneNumberCanonical &&
                                  coHostMutation.action === "remove"
                                    ? "Removing..."
                                    : "Remove"}
                                </button>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ) : null}
                      {canManageCoHosts ? (
                        <div className="tailgate-command-cohost-compose">
                          <div className="tailgate-command-cohost-compose-copy">
                            <h4>Add by phone</h4>
                            <p>
                              Send access by text. New co-hosts must sign up with the same phone
                              number to join this event.
                            </p>
                          </div>
                          <div className="tailgate-command-cohost-compose-row">
                            <input
                              className="text-input"
                              type="tel"
                              inputMode="tel"
                              aria-label="Co-host phone number"
                              value={coHostPhoneDraft}
                              onChange={(event) =>
                                setCoHostPhoneDraft(formatPhoneInput(event.target.value))
                              }
                              placeholder="(555) 555-5555"
                              disabled={Boolean(coHostMutation)}
                            />
                            <button
                              type="button"
                              className="primary-button"
                              onClick={() => void addCoHostByPhone()}
                              disabled={
                                toPhoneDigits(coHostPhoneDraft).length !== 10 ||
                                (coHostMutation?.id === toPhoneDigits(coHostPhoneDraft) &&
                                  coHostMutation.action === "add")
                              }
                            >
                              {coHostMutation?.id === toPhoneDigits(coHostPhoneDraft) &&
                              coHostMutation.action === "add"
                                ? "Sending..."
                                : "Text co-host"}
                            </button>
                          </div>
                        </div>
                      ) : null}
                      {coHostFeedback?.tone === "success" ? (
                        <p className="tailgate-details-inline-editor-success">{coHostFeedback.text}</p>
                      ) : null}
                      {coHostFeedback?.tone === "info" ? (
                        <p className="meta-muted">{coHostFeedback.text}</p>
                      ) : null}
                      {coHostFeedback?.tone === "error" ? (
                        <p className="tailgate-details-ticket-error">{coHostFeedback.text}</p>
                      ) : null}
                    </details>
                  ) : null}
                  <button
                    type="button"
                    className="tailgate-command-danger-button"
                    onClick={openCancelTailgateModal}
                    disabled={!canCancelTailgate}
                  >
                    {status === "cancelled"
                      ? "Tailgate cancelled"
                      : hasEventStarted
                      ? "Cancellation unavailable"
                      : cancelTailgateSubmitting
                      ? "Cancelling..."
                      : "Cancel tailgate"}
                  </button>
                </section>

                <section className="tailgate-command-panel" ref={editSectionRef} tabIndex={-1} aria-label="Event details">
                  <div className="section-header">
                    <div>
                      <h2>Event Brief</h2>
                      <p className="section-subtitle">
                        Review the details your guests see.
                      </p>
                    </div>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() =>
                        isInlineEditing ? cancelInlineEventEditor() : openInlineEventEditor(false)
                      }
                      disabled={!db || inlineEditSaving || !canEditCancelledEvent}
                    >
                      {isInlineEditing ? "Cancel edit" : "Edit details"}
                    </button>
                  </div>
                  {isInlineEditing ? (
                    <div className="tailgate-details-inline-editor">
                      <div className="tailgate-details-editing-banner" role="status">
                        <strong>Editing event</strong>
                        <span>Changes are not live until you save details.</span>
                      </div>
                      <div className="tailgate-details-inline-editor-grid">
                        <label className="input-group">
                          <span className="input-label">Event name</span>
                          <input
                            className="text-input"
                            value={inlineEditDraft.eventName}
                            onChange={(event) =>
                              setInlineEditDraft((previous) => ({
                                ...previous,
                                eventName: event.target.value
                              }))
                            }
                            placeholder="Tailgate event name"
                          />
                        </label>
                        <label className="input-group">
                          <span className="input-label">Location</span>
                          <input
                            className="text-input"
                            value={inlineEditDraft.locationSummary}
                            onChange={(event) =>
                              setInlineEditDraft((previous) => ({
                                ...previous,
                                locationSummary: event.target.value
                              }))
                            }
                            placeholder="Lot, street, city"
                          />
                        </label>
                        <label className="input-group">
                          <span className="input-label">Event date</span>
                          <input
                            className="text-input"
                            type="date"
                            value={inlineEditDraft.eventDate}
                            onChange={(event) =>
                              setInlineEditDraft((previous) =>
                                updateInlineEditStart(previous, {
                                  eventDate: event.target.value
                                }, detail.timeZone)
                              )
                            }
                          />
                        </label>
                        <label className="input-group">
                          <span className="input-label">Start time{detail.timeZone ? ` · ${timeZoneLabel(detail.timeZone)}` : ""}</span>
                          <input
                            className="text-input"
                            type="time"
                            value={inlineEditDraft.eventStartTime}
                            onChange={(event) =>
                              setInlineEditDraft((previous) =>
                                updateInlineEditStart(previous, {
                                  eventStartTime: event.target.value
                                }, detail.timeZone)
                              )
                            }
                          />
                        </label>
                        <label className="input-group">
                          <span className="input-label">End date</span>
                          <input
                            className="text-input"
                            type="date"
                            value={inlineEditDraft.eventEndDate}
                            onChange={(event) =>
                              setInlineEditDraft((previous) => ({
                                ...previous,
                                eventEndDate: event.target.value
                              }))
                            }
                          />
                        </label>
                        <label className="input-group">
                          <span className="input-label">End time</span>
                          <input
                            className="text-input"
                            type="time"
                            value={inlineEditDraft.eventEndTime}
                            onChange={(event) =>
                              setInlineEditDraft((previous) => ({
                                ...previous,
                                eventEndTime: event.target.value
                              }))
                            }
                          />
                        </label>
                      </div>
                      {inlineEditPaidTicketTypesFields}
                      <label className="input-group">
                        <span className="input-label">Description</span>
                        <textarea
                          className="text-input tailgate-details-inline-editor-description"
                          value={inlineEditDraft.description}
                          onChange={(event) =>
                            setInlineEditDraft((previous) => ({
                              ...previous,
                              description: event.target.value
                            }))
                          }
                          placeholder="Describe your setup, parking cues, and game-day vibe."
                        />
                      </label>
                      {inlineEditError ? (
                        <p className="tailgate-details-ticket-error">{inlineEditError}</p>
                      ) : null}
                      <div className="tailgate-details-inline-editor-actions">
                        <button
                          type="button"
                          className="primary-button"
                          onClick={() => void saveInlineEventDetails()}
                          disabled={inlineEditSaving}
                        >
                          {inlineEditSaving ? "Saving..." : "Save details"}
                        </button>
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={cancelInlineEventEditor}
                          disabled={inlineEditSaving}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {inlineEditSuccess ? (
                    <p className="tailgate-details-inline-editor-success">{inlineEditSuccess}</p>
                  ) : null}
                  <div className="tailgate-details-info-grid tailgate-command-info-grid">
                    <div className="tailgate-details-info-card">
                      <p>When</p>
                      <strong>
                        {detail.startDateTime ? detail.startDateTime.toLocaleDateString([], { timeZone: detail.timeZone }) : "TBD"}
                      </strong>
                      <span>{formatTimeRange(detail.startDateTime, detail.endDateTime, detail.timeZone)}</span>
                    </div>
                    <div className="tailgate-details-info-card">
                      <p>Where</p>
                      <strong>{locationLabel}</strong>
                      {canOpenMaps ? (
                        <button className="link-button" onClick={openMaps}>
                          Open in maps
                        </button>
                      ) : null}
                    </div>
                    <div className="tailgate-details-info-card">
                      <p>Type</p>
                      <strong>{getVisibilityLabel(detail.visibilityType)}</strong>
                      {detail.visibilityType === "open_paid" ? (
                        <span>{ticketInfoLabel}</span>
                      ) : (
                        <span>
                          {detail.capacity ? `${detail.capacity} max guests` : "No capacity limit"}
                        </span>
                      )}
                    </div>
                    <div className="tailgate-details-info-card">
                      <p>Event Size</p>
                      <strong>{eventSizeTag}</strong>
                      <span>{eventSizeSummary}</span>
                    </div>
                  </div>
                  {detail.cancelledAt ? (
                    <p className="tailgate-details-cancel-note">
                      Cancelled on {detail.cancelledAt.toLocaleString()}
                    </p>
                  ) : null}
                </section>
              </div>
            </article>
          ) : (
            <article className="tailgate-details-hero">
              <div className="season-event-type">
                <span>{getVisibilityLabel(detail.visibilityType)}</span>
                {showTicketPurchase ? <strong>{ticketInfoLabel}</strong> : null}
                {status && status !== "upcoming" ? (
                  <span className={`chip chip-status chip-${status}`}>{status}</span>
                ) : null}
              </div>
              <h2>{detail.eventName}</h2>
              <div className="tailgate-details-hero-facts">
                <p className="tailgate-details-subtitle">
                  <IconCalendar size={20} />
                  <span>{formatDateTimeRange(detail.startDateTime, detail.endDateTime, detail.timeZone)}</span>
                </p>
                <p className="tailgate-details-meta">
                  <IconLocation size={20} />
                  <span>{locationLabel}</span>
                </p>
              </div>
              <div className="tailgate-details-hero-host">
                <span className="tailgate-details-host-avatar" aria-hidden="true">
                  <IconUser size={18} />
                </span>
                <span>
                  <span className="tailgate-details-hero-host-label">Hosted by</span>
                  <strong>{publicHostDisplayName}</strong>
                </span>
              </div>
              {showTicketPurchase && (isSoldOut || isTicketSalesClosed) ? (
                <strong>{isSoldOut ? "Sold out" : "Sales closed"}</strong>
              ) : null}
              <div className="tailgate-details-hero-actions">
                {showGuestRsvpSection || showOpenFreeRsvpSection || showTicketPurchase ? (
                  <button
                    type="button"
                    className="primary-button tailgate-details-primary-action"
                    onClick={() =>
                      participationSectionRef.current?.scrollIntoView({
                        behavior: eventScrollBehavior(),
                        block: "center"
                      })
                    }
                  >
                    {showTicketPurchase
                      ? "Choose tickets"
                      : showOpenFreeRsvpSection
                      ? "RSVP now"
                      : "Respond to invite"}
                  </button>
                ) : null}
                {canOpenMaps ? (
                  <button className="secondary-button" onClick={openMaps}>
                    Open maps
                  </button>
                ) : null}
                {canContactHost ? (
                  <button
                    className="secondary-button"
                    onClick={
                      isContactHostComposerOpen
                        ? closeContactHostComposer
                        : openContactHostComposer
                    }
                  >
                    {isContactHostComposerOpen ? "Close contact" : "Contact host"}
                  </button>
                ) : null}
                <button
                  className="secondary-button"
                  onClick={() => navigate(`/tailgates/${detail.id}/feed`)}
                >
                  Event feed
                </button>
                <button className="secondary-button" onClick={copyEventShareLink}>
                  Copy share link
                </button>
              </div>
              {canContactHost && isContactHostComposerOpen ? (
                <div className="tailgate-details-host-broadcast tailgate-details-host-contact">
                  <label className="input-group" htmlFor="contact-host-message">
                    <span className="input-label">Email to {publicHostDisplayName}</span>
                    <textarea
                      id="contact-host-message"
                      className="text-input tailgate-details-host-broadcast-input"
                      value={contactHostMessage}
                      onChange={handleContactHostMessageChange}
                      maxLength={MAX_CONTACT_HOST_MESSAGE_LENGTH}
                      placeholder="Ask the host a question about parking, timing, what to bring, or anything else event-related."
                      rows={4}
                    />
                  </label>
                  <div className="tailgate-details-host-broadcast-actions">
                    <p className="tailgate-details-host-broadcast-counter">
                      {contactHostCharacterCount}/{MAX_CONTACT_HOST_MESSAGE_LENGTH}
                    </p>
                    <div className="tailgate-details-inline-editor-actions">
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={closeContactHostComposer}
                        disabled={contactHostSending}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="primary-button"
                        onClick={() => void submitContactHostMessage()}
                        disabled={!canSendContactHost}
                      >
                        {contactHostSending ? "Sending..." : "Send email"}
                      </button>
                    </div>
                  </div>
                  <p className="meta-muted">
                    Messages are limited to signed-in guests and rate-limited to reduce spam.
                  </p>
                </div>
              ) : null}
              {contactHostFeedback?.tone === "success" ? (
                <p className="tailgate-details-inline-editor-success">
                  {contactHostFeedback.text}
                </p>
              ) : null}
              {contactHostFeedback?.tone === "error" ? (
                <p className="tailgate-details-ticket-error">{contactHostFeedback.text}</p>
              ) : null}
              {detail.cancelledAt ? (
                <p className="tailgate-details-cancel-note">
                  Cancelled on {detail.cancelledAt.toLocaleString()}
                </p>
              ) : null}
            </article>
          )}

          {!isHostUser ? (
          <article className="tailgate-details-card" ref={eventSnapshotSectionRef}>
            <div className="section-header">
              <div>
                <h2>Key details</h2>
                <p className="section-subtitle">The essentials for game day.</p>
              </div>
              {isHostUser ? (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() =>
                    isInlineEditing ? cancelInlineEventEditor() : openInlineEventEditor(false)
                  }
                  disabled={!db || inlineEditSaving || !canEditCancelledEvent}
                >
                  {isInlineEditing ? "Cancel edit" : "Edit inline"}
                </button>
              ) : null}
            </div>
            {isInlineEditing ? (
              <div className="tailgate-details-inline-editor">
                <div className="tailgate-details-editing-banner" role="status">
                  <strong>Editing event</strong>
                  <span>Changes are not live until you save details.</span>
                </div>
                <div className="tailgate-details-inline-editor-grid">
                  <label className="input-group">
                    <span className="input-label">Event name</span>
                    <input
                      className="text-input"
                      value={inlineEditDraft.eventName}
                      onChange={(event) =>
                        setInlineEditDraft((previous) => ({
                          ...previous,
                          eventName: event.target.value
                        }))
                      }
                      placeholder="Tailgate event name"
                    />
                  </label>
                  <label className="input-group">
                    <span className="input-label">Location</span>
                    <input
                      className="text-input"
                      value={inlineEditDraft.locationSummary}
                      onChange={(event) =>
                        setInlineEditDraft((previous) => ({
                          ...previous,
                          locationSummary: event.target.value
                        }))
                      }
                      placeholder="Lot, street, city"
                    />
                  </label>
                  <label className="input-group">
                    <span className="input-label">Event date</span>
                    <input
                      className="text-input"
                      type="date"
                      value={inlineEditDraft.eventDate}
                      onChange={(event) =>
                        setInlineEditDraft((previous) =>
                          updateInlineEditStart(previous, {
                            eventDate: event.target.value
                          }, detail.timeZone)
                        )
                      }
                    />
                  </label>
                  <label className="input-group">
                    <span className="input-label">Start time{detail.timeZone ? ` · ${timeZoneLabel(detail.timeZone)}` : ""}</span>
                    <input
                      className="text-input"
                      type="time"
                      value={inlineEditDraft.eventStartTime}
                      onChange={(event) =>
                        setInlineEditDraft((previous) =>
                          updateInlineEditStart(previous, {
                            eventStartTime: event.target.value
                          }, detail.timeZone)
                        )
                      }
                    />
                  </label>
                  <label className="input-group">
                    <span className="input-label">End date</span>
                    <input
                      className="text-input"
                      type="date"
                      value={inlineEditDraft.eventEndDate}
                      onChange={(event) =>
                        setInlineEditDraft((previous) => ({
                          ...previous,
                          eventEndDate: event.target.value
                        }))
                      }
                    />
                  </label>
                  <label className="input-group">
                    <span className="input-label">End time</span>
                    <input
                      className="text-input"
                      type="time"
                      value={inlineEditDraft.eventEndTime}
                      onChange={(event) =>
                        setInlineEditDraft((previous) => ({
                          ...previous,
                          eventEndTime: event.target.value
                        }))
                      }
                    />
                  </label>
                </div>
                {inlineEditPaidTicketTypesFields}
                <label className="input-group">
                  <span className="input-label">Description</span>
                  <textarea
                    className="text-input tailgate-details-inline-editor-description"
                    value={inlineEditDraft.description}
                    onChange={(event) =>
                      setInlineEditDraft((previous) => ({
                        ...previous,
                        description: event.target.value
                      }))
                    }
                    placeholder="Describe your setup, parking cues, and game-day vibe."
                  />
                </label>
                {inlineEditError ? (
                  <p className="tailgate-details-ticket-error">{inlineEditError}</p>
                ) : null}
                <div className="tailgate-details-inline-editor-actions">
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => void saveInlineEventDetails()}
                    disabled={inlineEditSaving}
                  >
                    {inlineEditSaving ? "Saving..." : "Save details"}
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={cancelInlineEventEditor}
                    disabled={inlineEditSaving}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}
            {inlineEditSuccess ? (
              <p className="tailgate-details-inline-editor-success">{inlineEditSuccess}</p>
            ) : null}
            <div className="tailgate-details-key-facts">
              <div className="tailgate-details-key-fact">
                <span className="tailgate-details-key-fact-icon"><IconCalendar size={20} /></span>
                <span className="tailgate-details-key-fact-copy">
                  <small>Date &amp; time</small>
                  <strong>{detail.startDateTime ? detail.startDateTime.toLocaleDateString([], { timeZone: detail.timeZone }) : "TBD"}</strong>
                  <span>{formatTimeRange(detail.startDateTime, detail.endDateTime, detail.timeZone)}</span>
                </span>
              </div>
              <div className="tailgate-details-key-fact">
                <span className="tailgate-details-key-fact-icon"><IconLocation size={20} /></span>
                <span className="tailgate-details-key-fact-copy">
                  <small>Location</small>
                  <strong>{locationLabel}</strong>
                  {canOpenMaps ? (
                    <button className="link-button" onClick={openMaps}>View directions</button>
                  ) : null}
                </span>
              </div>
              <div className="tailgate-details-key-fact">
                <span className="tailgate-details-key-fact-icon"><IconCheckin size={20} /></span>
                <span className="tailgate-details-key-fact-copy">
                  <small>Entry</small>
                  <strong>{getVisibilityLabel(detail.visibilityType)}</strong>
                  <span>
                    {detail.visibilityType === "open_paid"
                      ? ticketInfoLabel
                      : detail.capacity
                      ? `${detail.capacity} max guests`
                      : "No capacity limit"}
                  </span>
                </span>
              </div>
              <div className="tailgate-details-key-fact">
                <span className="tailgate-details-key-fact-icon"><IconUser size={20} /></span>
                <span className="tailgate-details-key-fact-copy">
                  <small>Crowd</small>
                  <strong>{eventSizeTag}</strong>
                  <span>{eventSizeSummary}</span>
                </span>
              </div>
            </div>
            {showGuestRsvpSection ? (
              <div className="tailgate-details-rsvp-block" ref={participationSectionRef}>
                <div className="tailgate-details-ticket-row">
                  <p className="tailgate-details-ticket-title">Your RSVP</p>
                  <span className={`tailgate-details-rsvp-status ${rsvpStatusMeta.className}`}>
                    {rsvpStatusMeta.label}
                  </span>
                </div>
                <p className="tailgate-details-ticket-copy">{rsvpStatusMeta.description}</p>
                {user || canRespondToInviteViaLink ? (
                  <>
                    <div className="tailgate-details-rsvp-options">
                      <button
                        type="button"
                        className={`tailgate-details-rsvp-option${
                          rsvpDraftChoice === "Attending" ? " is-active is-going" : ""
                        }`}
                        onClick={() => setRsvpDraftChoice("Attending")}
                        aria-pressed={rsvpDraftChoice === "Attending"}
                        disabled={rsvpSaving}
                      >
                        <span>Going</span>
                        <small>{rsvpDraftChoice === "Attending" ? "✓ Selected" : "Select"}</small>
                      </button>
                      <button
                        type="button"
                        className={`tailgate-details-rsvp-option${
                          rsvpDraftChoice === "Not Attending"
                            ? " is-active is-not-going"
                            : ""
                        }`}
                        onClick={() => setRsvpDraftChoice("Not Attending")}
                        aria-pressed={rsvpDraftChoice === "Not Attending"}
                        disabled={rsvpSaving}
                      >
                        <span>Not Going</span>
                        <small>{rsvpDraftChoice === "Not Attending" ? "✓ Selected" : "Select"}</small>
                      </button>
                    </div>
                    <p className="tailgate-details-ticket-copy" aria-live="polite">
                      Selected: <strong>{rsvpDraftChoice === "Attending" ? "Going" : "Not Going"}</strong>. Save your RSVP below to confirm.
                    </p>
                    {detail.allowGuestPlusOnInvite !== true ? (
                      <p className="tailgate-details-ticket-copy app-note">
                        This invite does not include guest +1 permissions.
                      </p>
                    ) : null}
                    {plusGuestsEnabled ? (
                      <div className="tailgate-details-plus-guests">
                        <div className="tailgate-details-ticket-row">
                          <p className="tailgate-details-ticket-title">Guests you&rsquo;re bringing</p>
                          <span className="tailgate-details-plus-limit">Limit: {plusGuestLimit}</span>
                        </div>
                        <p className="tailgate-details-ticket-copy">
                          Enter your total guests. Guests with contact info count first, and the
                          rest stay anonymous.
                        </p>
                        <label className="input-label" htmlFor="rsvp-guest-count">
                          Total guests you are bringing
                        </label>
                        <input
                          id="rsvp-guest-count"
                          className="tailgate-details-plus-input"
                          inputMode="numeric"
                          value={inviteGuestCount}
                          onChange={(event) =>
                            setInviteGuestCount(sanitizeGuestCountInput(event.target.value))
                          }
                          placeholder="0"
                          disabled={rsvpSaving}
                        />
                        <div className="tailgate-details-plus-list">
                          {invitePlusGuests.map((guest, index) => (
                            <div className="tailgate-details-plus-card" key={guest.id}>
                              <div className="tailgate-details-ticket-row">
                                <p className="tailgate-details-ticket-title">Guest #{index + 1}</p>
                                <button
                                  type="button"
                                  className="ghost-button"
                                  onClick={() =>
                                    setInvitePlusGuests((previous) =>
                                      previous.filter((entry) => entry.id !== guest.id)
                                    )
                                  }
                                  disabled={rsvpSaving}
                                >
                                  Remove
                                </button>
                              </div>
                              <div className="tailgate-details-plus-grid">
                                <label>
                                  <span className="input-label">Name</span>
                                  <input
                                    className="tailgate-details-plus-input"
                                    value={guest.name}
                                    onChange={(event) =>
                                      setInvitePlusGuests((previous) =>
                                        previous.map((entry) =>
                                          entry.id === guest.id
                                            ? { ...entry, name: event.target.value }
                                            : entry
                                        )
                                      )
                                    }
                                    placeholder="Name (optional)"
                                    disabled={rsvpSaving}
                                  />
                                </label>
                                <label>
                                  <span className="input-label">Phone</span>
                                  <input
                                    className="tailgate-details-plus-input"
                                    inputMode="tel"
                                    value={guest.phone}
                                    onChange={(event) =>
                                      setInvitePlusGuests((previous) =>
                                        previous.map((entry) =>
                                          entry.id === guest.id
                                            ? {
                                                ...entry,
                                                phone: formatPhoneInput(event.target.value)
                                              }
                                            : entry
                                        )
                                      )
                                    }
                                    placeholder="Phone (required to link)"
                                    disabled={rsvpSaving}
                                  />
                                </label>
                              </div>
                            </div>
                          ))}
                        </div>
                        <button
                          type="button"
                          className="secondary-button tailgate-details-plus-add"
                          onClick={() =>
                            setInvitePlusGuests((previous) => [
                              ...previous,
                              {
                                id: `${Date.now()}-${previous.length}`,
                                attendeeId: undefined,
                                name: "",
                                phone: ""
                              }
                            ])
                          }
                          disabled={!canAddContactGuest || rsvpSaving}
                        >
                          Add guest contact
                        </button>
                      </div>
                    ) : null}
                    <button
                      type="button"
                      className="primary-button tailgate-details-rsvp-save"
                      onClick={() => void updateGuestRsvp(rsvpDraftChoice)}
                      disabled={rsvpSaving}
                    >
                      {rsvpSaving
                        ? rsvpPendingChoice === "Not Attending"
                          ? "Saving not going..."
                          : "Saving RSVP..."
                        : "Save RSVP"}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() =>
                      navigate(
                        `/login?mode=login&redirect=${encodeURIComponent(
                          `${location.pathname}${location.search}`
                        )}`
                      )
                    }
                  >
                    Sign in to RSVP
                  </button>
                )}
                {rsvpError ? <p className="tailgate-details-ticket-error" role="alert">{rsvpError}</p> : null}
                {rsvpSuccess ? (
                  <p className="tailgate-details-inline-editor-success" role="status">{rsvpSuccess}</p>
                ) : null}
              </div>
            ) : null}
            {showOpenFreeRsvpSection ? (
              <div className="tailgate-details-rsvp-block" ref={participationSectionRef}>
                <div className="tailgate-details-ticket-row">
                  <p className="tailgate-details-ticket-title">Join this tailgate</p>
                  <span
                    className={`tailgate-details-rsvp-status ${
                      isOpenFreeUserGoing
                        ? "tailgate-details-rsvp-status-going"
                        : "tailgate-details-rsvp-status-pending"
                    }`}
                  >
                    {isOpenFreeUserGoing ? "You're in" : "Open RSVP"}
                  </span>
                </div>
                <p className="tailgate-details-ticket-copy">
                  Let the host know how many are coming with your group.
                </p>
                {user ? (
                  <>
                    <div className="tailgate-details-open-free-qty">
                      <label className="input-label" htmlFor="rsvp-party-size">How many are coming?</label>
                      <div className="tailgate-details-open-free-qty-row">
                        <button
                          type="button"
                          className="secondary-button"
                          aria-label="Decrease party size"
                          onClick={() => adjustOpenFreePartySize(-1)}
                          disabled={openFreePartySize <= 1 || rsvpSaving}
                        >
                          -
                        </button>
                        <input
                          id="rsvp-party-size"
                          className="text-input tailgate-details-open-free-input"
                          inputMode="numeric"
                          value={String(openFreePartySize)}
                          onChange={(event) => handleOpenFreePartySizeChange(event.target.value)}
                          disabled={rsvpSaving}
                        />
                        <button
                          type="button"
                          className="secondary-button"
                          aria-label="Increase party size"
                          onClick={() => adjustOpenFreePartySize(1)}
                          disabled={
                            openFreePartySize >= MAX_OPEN_FREE_PARTY_SIZE || rsvpSaving
                          }
                        >
                          +
                        </button>
                      </div>
                      <p className="tailgate-details-ticket-total">{openFreeBringLabel}</p>
                    </div>
                    <button
                      type="button"
                      className="primary-button tailgate-details-rsvp-save"
                      onClick={() => void saveOpenFreeRsvp()}
                      disabled={rsvpSaving}
                    >
                      {rsvpSaving
                        ? "Saving..."
                        : isOpenFreeUserGoing
                        ? "Update my count"
                        : "I'm coming"}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() =>
                      navigate(
                        `/login?mode=login&redirect=${encodeURIComponent(
                          `${location.pathname}${location.search}`
                        )}`
                      )
                    }
                  >
                    Sign in to RSVP
                  </button>
                )}
                {rsvpError ? <p className="tailgate-details-ticket-error" role="alert">{rsvpError}</p> : null}
                {rsvpSuccess ? (
                  <p className="tailgate-details-inline-editor-success" role="status">{rsvpSuccess}</p>
                ) : null}
              </div>
            ) : null}
            {showTicketPurchase ? (
              <div className="tailgate-details-ticket-block" ref={participationSectionRef}>
                <div className="tailgate-details-ticket-row">
                  <p className="tailgate-details-ticket-title">Buy tickets</p>
                  <span className="chip chip-upcoming">{ticketInfoLabel}</span>
                </div>
                <p className="tailgate-details-ticket-copy">
                  Review the options, then choose your ticket type and quantity below.
                </p>
                {ticketInfoMeta ? (
                  <p className="tailgate-details-ticket-copy tailgate-details-ticket-copy-secondary">
                    {ticketInfoMeta}
                  </p>
                ) : null}
                <div className="tailgate-details-ticket-type-list">
                  {ticketTypeSelectOptions.map((ticketTypeOption) => (
                    <div
                      key={ticketTypeOption.id}
                      className={`tailgate-details-ticket-type-card${
                        ticketTypeOption.id === selectedTicketType?.id ? " is-selected" : ""
                      }`}
                    >
                      <div className="tailgate-details-ticket-type-card-copy">
                        <div className="tailgate-details-ticket-type-card-title-row">
                          <strong>{ticketTypeOption.name}</strong>
                          {ticketTypeOption.availabilityLabel ? (
                            <span className="tailgate-details-ticket-type-card-chip">
                              {ticketTypeOption.availabilityLabel}
                            </span>
                          ) : null}
                        </div>
                        <span>
                          {ticketTypeOption.description?.trim() ||
                            "Select a ticket type below to continue."}
                        </span>
                      </div>
                      <div className="tailgate-details-ticket-type-card-meta">
                        <strong>{ticketTypeOption.priceLabel}</strong>
                        {ticketTypeOption.id === selectedTicketType?.id ? (
                          <span>Selected in checkout</span>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
                {selectedTicketType && !isSoldOut && !isTicketSalesClosed && !isEmbeddedMapPanel ? (
                  <button type="button" className="link-button" onClick={() => document.getElementById("sticky-ticket-type-select")?.focus()}>
                    Choose ticket type and quantity
                  </button>
                ) : null}
                <p className="tailgate-details-ticket-copy">{ticketStatusMessage}</p>
                {ticketTotalLabel && !isSoldOut ? (
                  <p className="tailgate-details-ticket-total">Current total {ticketTotalLabel}</p>
                ) : null}
              </div>
            ) : null}
          </article>
          ) : null}

          <article
            className={`tailgate-details-card${
              isHostUser ? " tailgate-host-dashboard-card tailgate-host-expectations-card" : ""
            }`}
          >
            <div className="section-header">
              <div>
                <h2>What To Expect</h2>
                <p className="section-subtitle">
                  {isHostUser
                    ? "What guests should understand before they arrive."
                    : "Host-set expectations for guests."}
                </p>
              </div>
            </div>
            {expectationChips.length > 0 ? (
              <div className="tailgate-details-expectation-row">
                {expectationChips.map((chip) => (
                  <span key={chip} className="chip chip-outline">{chip}</span>
                ))}
              </div>
            ) : (
              <p className="meta-muted">Host has not added expectations yet.</p>
            )}
            {detail.description ? (
              <p className="tailgate-details-description">{detail.description}</p>
            ) : null}
          </article>

          {canViewTimeline ? (
            <article
              className={`tailgate-details-card${
                isHostUser ? " tailgate-host-dashboard-card tailgate-host-ops-card" : ""
              }`}
              ref={timelineSectionRef}
            >
              <div className="section-header">
                <div>
                  <h2>Timeline</h2>
                  <p className="section-subtitle">
                    {isHostUser
                      ? "Build, edit, and publish the run of show."
                      : "Host-published run-of-show for this tailgate."}
                  </p>
                </div>
              </div>
              {isHostUser ? (
                <div className="tailgate-timeline-host-tools">
                  <div className="tailgate-timeline-time-row">
                    <label className="input-label" htmlFor="tailgate-event-start-time">
                      Countdown target time
                    </label>
                    <div className="tailgate-timeline-time-actions">
                      <input
                        id="tailgate-event-start-time"
                        className="text-input"
                        type="time"
                        value={eventStartInput}
                        onChange={(event) => setEventStartInput(event.target.value)}
                      />
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => void saveEventStartTime()}
                      >
                        Save countdown time
                      </button>
                    </div>
                  </div>
                  <p className="meta-muted">Used only for “Time until event” on schedule cards. This does not change the tailgate’s start or end time.</p>
                  <div className="tailgate-timeline-publish-row">
                    <p className="meta-muted">{timelinePublishLabel}</p>
                    <button
                      type="button"
                      className={detail.schedulePublished ? "secondary-button" : "primary-button"}
                      onClick={() => void toggleTimelinePublish()}
                      disabled={publishingTimeline}
                    >
                      {publishingTimeline
                        ? "Saving..."
                        : detail.schedulePublished
                        ? "Unpublish schedule"
                        : "Publish schedule"}
                    </button>
                  </div>
                  <div className="tailgate-timeline-editor">
                    <div className="tailgate-timeline-grid">
                      <label className="input-group">
                        <span className="input-label">Step title</span>
                        <input
                          className="text-input"
                          value={timelineDraft.title}
                          onChange={(event) =>
                            setTimelineDraft((previous) => ({
                              ...previous,
                              title: event.target.value
                            }))
                          }
                          placeholder="Grill setup"
                        />
                      </label>
                      <label className="input-group">
                        <span className="input-label">Start time{detail.timeZone ? ` · ${timeZoneLabel(detail.timeZone)}` : ""}</span>
                        <input
                          className="text-input"
                          type="time"
                          value={timelineDraft.startTime}
                          onChange={(event) =>
                            setTimelineDraft((previous) => ({
                              ...previous,
                              startTime: event.target.value
                            }))
                          }
                        />
                      </label>
                    </div>
                    <label className="input-group">
                      <span className="input-label">Description (optional)</span>
                      <textarea
                        className="text-input tailgate-timeline-description-input"
                        value={timelineDraft.description}
                        onChange={(event) =>
                          setTimelineDraft((previous) => ({
                            ...previous,
                            description: event.target.value
                          }))
                        }
                        placeholder="Prep stations and coolers for early arrivals."
                      />
                    </label>
                    <p className="input-label">Duration</p>
                    <div className="tailgate-timeline-duration-grid">
                      <label className="input-group">
                        <input
                          className="text-input"
                          value={timelineDraft.durationHours}
                          onChange={(event) =>
                            setTimelineDraft((previous) => ({
                              ...previous,
                              durationHours: event.target.value.replace(/\D/g, "")
                            }))
                          }
                          placeholder="0"
                        />
                        <span className="meta-muted">Hours</span>
                      </label>
                      <label className="input-group">
                        <input
                          className="text-input"
                          value={timelineDraft.durationMinutes}
                          onChange={(event) =>
                            setTimelineDraft((previous) => ({
                              ...previous,
                              durationMinutes: event.target.value.replace(/\D/g, "")
                            }))
                          }
                          placeholder="30"
                        />
                        <span className="meta-muted">Minutes</span>
                      </label>
                      <label className="input-group">
                        <input
                          className="text-input"
                          value={timelineDraft.durationSeconds}
                          onChange={(event) =>
                            setTimelineDraft((previous) => ({
                              ...previous,
                              durationSeconds: event.target.value.replace(/\D/g, "")
                            }))
                          }
                          placeholder="0"
                        />
                        <span className="meta-muted">Seconds</span>
                      </label>
                    </div>
                    <div className="tailgate-timeline-editor-actions">
                      <button
                        type="button"
                        className="primary-button"
                        onClick={() => void saveTimelineStep()}
                        disabled={timelineSaving}
                      >
                        {timelineSaving
                          ? "Saving..."
                          : editingTimelineId
                          ? "Save step"
                          : "Add step"}
                      </button>
                      {editingTimelineId ? (
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={resetTimelineDraft}
                          disabled={timelineSaving}
                        >
                          Cancel edit
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}
              {timelineError ? (
                <p className="tailgate-details-ticket-error">{timelineError}</p>
              ) : null}
              <div className="tailgate-timeline-list">
                {!user?.uid ? (
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() =>
                      navigate(
                        `/login?mode=login&redirect=${encodeURIComponent(
                          `${location.pathname}${location.search}`
                        )}`
                      )
                    }
                  >
                    Sign in to view the timeline
                  </button>
                ) : timelineLoading ? (
                  <p className="meta-muted">Loading timeline...</p>
                ) : timelineSteps.length > 0 ? (
                  timelineSteps.map((step) => {
                    const endTime = step.timestampEnd ?? step.timestampStart;
                    const timeUntilEvent = timelineCountdownTarget
                      ? formatDurationCountdown(
                          scheduleTimeRemaining(timelineCountdownTarget, endTime)
                        )
                      : "--:--:--";
                    return (
                      <div className="tailgate-timeline-row" key={step.id}>
                        <div>
                          <p className="tailgate-details-attendee-name">{step.title}</p>
                          {step.description ? (
                            <p className="tailgate-timeline-row-description">
                              {step.description}
                            </p>
                          ) : null}
                          <p className="tailgate-details-attendee-meta">
                            {step.timestampStart.toLocaleTimeString([], { timeZone: detail.timeZone, timeZoneName: "short",
                              hour: "numeric",
                              minute: "2-digit"
                            })}{" "}
                            -{" "}
                            {endTime.toLocaleTimeString([], { timeZone: detail.timeZone, timeZoneName: "short",
                              hour: "numeric",
                              minute: "2-digit"
                            })}
                          </p>
                          <p className="tailgate-timeline-row-countdown">
                            Time until event: {timeUntilEvent}
                          </p>
                        </div>
                        {isHostUser ? (
                          <div className="tailgate-timeline-row-actions">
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
                              onClick={() => void removeTimelineStep(step.id)}
                            >
                              Remove
                            </button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                ) : (
                  <p className="meta-muted">
                    {isHostUser
                      ? "No timeline steps yet."
                      : "No schedule has been published yet."}
                  </p>
                )}
              </div>
            </article>
          ) : null}

          {showQuizModule ? (
            <article
              className="tailgate-details-card tailgate-host-dashboard-card tailgate-host-quiz-card tailgate-host-full-span"
              ref={quizSectionRef}
            >
              <div className="section-header">
                <div>
                  <h2>Quiz</h2>
                  <p className="section-subtitle">
                    {hasSavedQuiz
                      ? "Build or edit trivia for this invite-only tailgate."
                      : "Create trivia for this invite-only tailgate."}
                  </p>
                </div>
              </div>
              {quizLoading ? (
                <p className="meta-muted">Loading quiz...</p>
              ) : (
                <div className="tailgate-quiz-host-tools">
                  <label className="input-group">
                    <span className="input-label">Quiz name</span>
                    <input
                      className="text-input"
                      value={quizTitle}
                      onChange={(event) => {
                        setQuizTitle(event.target.value);
                        if (quizTitleError && event.target.value.trim()) {
                          setQuizTitleError("");
                        }
                        setQuizValidationMessage(null);
                        setQuizError(null);
                        setQuizSuccess(null);
                      }}
                      placeholder="Ex: Steelers Pregame Trivia"
                    />
                  </label>
                  {quizTitleError ? (
                    <p className="tailgate-details-ticket-error">{quizTitleError}</p>
                  ) : null}
                  {quizValidationMessage ? (
                    <p className="tailgate-details-ticket-error">{quizValidationMessage}</p>
                  ) : null}
                  {quizError ? (
                    <p className="tailgate-details-ticket-error">{quizError}</p>
                  ) : null}
                  {quizSuccess ? (
                    <p className="tailgate-details-inline-editor-success">{quizSuccess}</p>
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
                          className={`create-wizard-quiz-chip ${active ? "active" : ""} ${
                            hasError ? "error" : ""
                          }`}
                          onClick={() => setCurrentQuizQuestionIndex(index)}
                        >
                          <span>Q{index + 1}</span>
                          {hasError ? (
                            <span className="create-wizard-quiz-chip-status">!</span>
                          ) : null}
                          {!hasError && complete ? (
                            <span className="create-wizard-quiz-chip-status">✓</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>

                  <div className="tailgate-quiz-editor">
                    <div className="tailgate-quiz-editor-actions">
                      {quizQuestions.length > 1 ? (
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={handleDeleteCurrentQuizQuestion}
                          disabled={quizSaving}
                        >
                          Delete question
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={handleAddQuizQuestion}
                        disabled={quizQuestions.length >= MAX_QUIZ_QUESTIONS || quizSaving}
                      >
                        Add question
                      </button>
                    </div>

                    <div className="create-wizard-quiz-type-toggle">
                      <button
                        type="button"
                        className={`secondary-button ${
                          currentQuizQuestion.type === "multiple" ? "active" : ""
                        }`}
                        onClick={() => setQuizQuestionType("multiple")}
                        disabled={quizSaving}
                      >
                        Multiple Choice
                      </button>
                      <button
                        type="button"
                        className={`secondary-button ${
                          currentQuizQuestion.type === "truefalse" ? "active" : ""
                        }`}
                        onClick={() => setQuizQuestionType("truefalse")}
                        disabled={quizSaving}
                      >
                        True / False
                      </button>
                    </div>

                    <label className="input-group">
                      <span className="input-label">Question text</span>
                      <textarea
                        className="text-input tailgate-timeline-description-input"
                        value={currentQuizQuestion.questionText}
                        onChange={(event) => updateQuizQuestionText(event.target.value)}
                        placeholder="Ask something fun..."
                        disabled={quizSaving}
                      />
                    </label>
                    {currentQuizErrors.questionText ? (
                      <p className="tailgate-details-ticket-error">
                        {currentQuizErrors.questionText}
                      </p>
                    ) : null}

                    <p className="input-label create-wizard-choice-label">Choices</p>
                    <div className="create-wizard-choice-grid">
                      {currentQuizQuestion.choices.map((choice) => (
                        <div
                          key={choice.id}
                          className="create-wizard-choice-row create-wizard-quiz-choice-row"
                        >
                          <button
                            type="button"
                            className={`create-wizard-choice-radio ${
                              currentQuizQuestion.correctChoiceId === choice.id ? "active" : ""
                            }`}
                            onClick={() => setQuizCorrectChoice(choice.id)}
                            disabled={quizSaving}
                          >
                            {currentQuizQuestion.type === "truefalse"
                              ? choice.text.charAt(0).toUpperCase()
                              : choice.id.toUpperCase()}
                          </button>
                          <input
                            className="text-input create-wizard-input"
                            value={choice.text}
                            onChange={(event) =>
                              updateQuizChoiceText(choice.id, event.target.value)
                            }
                            placeholder={`Choice ${choice.id.toUpperCase()}`}
                            disabled={
                              currentQuizQuestion.type === "truefalse" || quizSaving
                            }
                          />
                        </div>
                      ))}
                    </div>
                    {currentQuizErrors.correctChoiceId ? (
                      <p className="tailgate-details-ticket-error">
                        {currentQuizErrors.correctChoiceId}
                      </p>
                    ) : null}
                    {currentQuizErrors.choices
                      ? Object.entries(currentQuizErrors.choices).map(([choiceId, message]) => (
                          <p
                            key={`${choiceId}-${message}`}
                            className="tailgate-details-ticket-error"
                          >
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
                  </div>

                  <div className="tailgate-quiz-editor-actions">
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => void saveQuiz()}
                      disabled={quizSaving}
                    >
                      {quizSaving ? "Saving..." : quizDocId ? "Update quiz" : "Save quiz"}
                    </button>
                    <span className="meta-muted">
                      {existingQuizQuestionCount} question
                      {existingQuizQuestionCount === 1 ? "" : "s"} ready
                    </span>
                  </div>
                </div>
              )}
            </article>
          ) : null}

          <article
            className={`tailgate-details-card${
              isHostUser ? " tailgate-host-dashboard-card tailgate-host-map-card" : ""
            }`}
          >
            <div className="section-header">
              <div>
                <h2>Meet-up Spot</h2>
                <p className="section-subtitle">
                  {isHostUser ? "Map, parking context, and exact pin placement." : meetUpSubtitle}
                </p>
              </div>
            </div>
            {hasExactPin || generalLocationQuery ? (
              <p className="tailgate-details-map-note">
                {hasExactPin
                  ? "Exact in-lot pin shared by host."
                  : `Showing the venue for ${locationFallbackNote}. Host can drop the exact in-lot pin later.`}
              </p>
            ) : null}
            {mapUrl ? (
              <iframe className="tailgate-details-map" src={mapUrl} title="Tailgate map preview" />
            ) : (
              <div className="tailgate-details-map-placeholder">
                {MAPS_API_KEY
                  ? `No coordinates yet. ${locationFallbackNote}. Host can drop an exact location pin from Host Controls.`
                  : "Map preview unavailable."}
              </div>
            )}
            {canOpenMaps ? (
              <button type="button" className="secondary-button" onClick={openMaps}>
                Open in maps
              </button>
            ) : null}
          </article>

          {canShowWhosComingSection ? (
            <article
              className={`tailgate-details-card${
                isHostUser ? " tailgate-host-dashboard-card tailgate-host-attendees-card" : ""
              }`}
              aria-label={isHostUser ? "Guest list" : "Who's going"}
            >
              <div className="section-header">
                <div>
                  <h2>{isHostUser ? "Invitations" : "Who's Going"}</h2>
                  <p className="section-subtitle">
                    {isHostUser ? "Invite guests and track their replies." : "Filter by RSVP status."}
                  </p>
                </div>
              </div>
              {isHostUser ? (
                <div className="tailgate-details-attendee-invite" role="group" aria-label="Invite guests" ref={inviteSectionRef} tabIndex={-1}>
                  {canManageGuestInvites ? (
                    <>
                      {detail.inviteDeliveryMode === "manual" ? (
                        <section aria-label="Unsent invitations">
                          <h3>Unsent invitations ({detail.draftInvitees?.length ?? 0})</h3>
                          <p>Guests saved here have not been invited. Adding a guest saves them until you choose to send.</p>
                          <ul>{(detail.draftInvitees ?? []).map((guest) => (
                            <li key={guest.id}>{guest.name} — {guest.email || guest.phone || "No contact details"}
                              <button type="button" className="secondary-button" disabled={guestInviteSaving}
                                aria-label={`Remove saved guest ${guest.name}`}
                                onClick={() => void removeDraftInvite(guest.id)}>Remove</button>
                            </li>
                          ))}</ul>
                          <button type="button" className="primary-button"
                            disabled={guestInviteSaving || !detail.draftInvitees?.some((guest) => guest.email || guest.phone)}
                            onClick={() => void sendDraftInvitations()}>
                            {guestInviteSaving ? "Saving…" : "Send invitations"}
                          </button>
                        </section>
                      ) : null}
                      <div className="tailgate-details-attendee-invite-header">
                        <div>
                          <p className="tailgate-details-attendee-invite-title">Invite guest</p>
                          <p className="tailgate-details-attendee-invite-copy">
                            Add a phone number or email so your guest can receive an invitation.
                          </p>
                        </div>
                      </div>
                      <div className="tailgate-details-attendee-invite-grid">
                        <label className="input-group tailgate-details-attendee-invite-field tailgate-details-attendee-invite-field-primary">
                          <span className="input-label">Guest name</span>
                          <input
                            className="text-input"
                            value={guestInviteDraft.name}
                            onChange={(event) =>
                              setGuestInviteDraft((previous) => ({
                                ...previous,
                                name: event.target.value
                              }))
                            }
                            placeholder="Jane Doe"
                          />
                        </label>
                        <label className="input-group tailgate-details-attendee-invite-field">
                          <span className="input-label">Phone (optional)</span>
                          <input
                            className="text-input"
                            value={guestInviteDraft.phone}
                            onChange={(event) =>
                              setGuestInviteDraft((previous) => ({
                                ...previous,
                                phone: formatPhoneInput(event.target.value)
                              }))
                            }
                            placeholder="(555) 555-5555"
                            inputMode="tel"
                          />
                        </label>
                        <label className="input-group tailgate-details-attendee-invite-field">
                          <span className="input-label">Email (optional)</span>
                          <input
                            className="text-input"
                            value={guestInviteDraft.email}
                            onChange={(event) =>
                              setGuestInviteDraft((previous) => ({
                                ...previous,
                                email: event.target.value
                              }))
                            }
                            placeholder="jane@example.com"
                            inputMode="email"
                          />
                        </label>
                      </div>
                      <div className="tailgate-details-attendee-invite-actions">
                        <div className="tailgate-details-attendee-invite-feedback" role="status">
                          {guestInviteError ? (
                            <p className="tailgate-details-ticket-error">{guestInviteError}</p>
                          ) : null}
                          {guestInviteSuccess ? (
                            <p className="tailgate-details-inline-editor-success">
                              {guestInviteSuccess}
                            </p>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="primary-button"
                          onClick={() => void addGuestInvite()}
                          disabled={guestInviteSaving}
                        >
                          {guestInviteSaving ? "Adding..." : "Add guest"}
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="meta-muted">
                      Manual guest invites are available for invite-only tailgates.
                    </p>
                  )}
                </div>
              ) : null}
              <div className="tailgate-details-attendee-browser" role="group" aria-label="Guest list" ref={attendeeSectionRef} tabIndex={-1}>
                <div className="tailgate-details-attendee-controls">
                  <div className="tailgate-details-attendee-toolbar">
                    <div>
                      <h3>Guest list</h3>
                      <p className="tailgate-details-attendee-summary">{attendeeSummaryLabel}</p>
                    </div>
                    <label className="input-group tailgate-details-attendee-search-group">
                      <span className="input-label">Search guests</span>
                      <input
                        className="text-input tailgate-details-attendee-search"
                        value={guestSearchQuery}
                        onChange={(event) => setGuestSearchQuery(event.target.value)}
                        placeholder="Search by name, email, or phone"
                      />
                    </label>
                  </div>
                  <div className="tailgate-details-filter-row">
                    {([
                      { key: "All", label: `All (${attendeeCounts.totalHeadcount})` },
                      { key: "Going", label: `Going (${attendeeCounts.goingHeadcount})` },
                      { key: "Pending", label: `Pending (${attendeeCounts.pending})` },
                      { key: "Not Going", label: `Not Going (${attendeeCounts.notGoing})` }
                    ] as Array<{ key: AttendeeFilterKey; label: string }>).map((filter) => (
                      <button
                        key={filter.key}
                        className={`tailgate-details-filter-chip${
                          attendeeFilter === filter.key ? " is-active" : ""
                        }`}
                        type="button"
                        aria-pressed={attendeeFilter === filter.key}
                        onClick={() => setAttendeeFilter(filter.key)}
                      >
                        {filter.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="tailgate-details-attendee-list">
                  {visibleAttendees.length > 0 ? (
                    visibleAttendees.map((attendee) => {
                    const meta = attendeeStatusMeta[attendee.status];
                    const anonymousPlusCount = resolveAnonymousPlusGuests(attendee);
                    const attendeeMeta = [
                      attendee.email,
                      attendee.phone,
                      anonymousPlusCount > 0
                        ? `+${anonymousPlusCount} guest${anonymousPlusCount === 1 ? "" : "s"}`
                        : null
                    ]
                      .map((value) => value?.trim())
                      .filter((value): value is string => Boolean(value))
                      .join(" · ");
                    return (
                      <div className="tailgate-details-attendee-row" key={attendee.id}>
                        <span className="tailgate-command-guest-preview-avatar" aria-hidden="true">
                          {guestInitials(attendee.name)}
                        </span>
                        <div>
                          <p className="tailgate-details-attendee-name">{attendee.name}</p>
                          {attendeeMeta ? (
                            <p className="tailgate-details-attendee-meta">{attendeeMeta}</p>
                          ) : null}
                        </div>
                        <span className={`chip ${meta.className}`}>{meta.label}</span>
                      </div>
                    );
                    })
                  ) : (
                    <p className="meta-muted">
                      {deferredGuestSearchQuery
                        ? "No guests match this search."
                        : "No attendees for this filter yet."}
                    </p>
                  )}
                </div>
              </div>
            </article>
          ) : null}
        </section>
      );

  const stickyCartBar =
    !isEmbeddedMapPanel &&
    showTicketPurchase &&
    Boolean(selectedTicketType) &&
    !isSoldOut &&
    !isTicketSalesClosed ? (
      <div
        className={`season-cart tailgate-details-sticky-cart${user ? " is-app-shell" : " is-public-shell"}`}
      >
        <div className="tailgate-details-sticky-cart-inner">
          <div className="tailgate-details-sticky-cart-controls">
            <div className="tailgate-details-sticky-cart-field">
              <TicketTypeSelect
                id="sticky-ticket-type-select"
                label="Ticket type"
                value={selectedTicketType?.id ?? ""}
                options={ticketTypeSelectOptions}
                compact
                openUpwards
                onChange={(nextValue) => {
                  setSelectedTicketTypeId(nextValue);
                  setCheckoutError(null);
                  const ticketType = eventTicketTypes.find((item) => item.id === nextValue);
                  trackPaidTailgateEvent("ticket_type_selected", {
                    tailgateId: detail.id,
                    hostId: detail.hostId,
                    ticketTypeId: nextValue,
                    price: ticketType ? ticketType.priceCents / 100 : undefined,
                    quantity: ticketQuantity,
                    dedupeKey: `selection:${detail.id}:${nextValue}`
                  });
                }}
              />
            </div>
            <div className="tailgate-details-sticky-cart-field tailgate-details-sticky-cart-field-quantity">
              <span className="tailgate-details-sticky-cart-field-label">Quantity</span>
              <div className="tailgate-details-ticket-qty tailgate-details-sticky-cart-qty">
                <button
                  type="button"
                  className="secondary-button"
                  aria-label="Decrease ticket quantity"
                  onClick={() => {
                    const nextQuantity = Math.max(1, ticketQuantity - 1);
                    setTicketQuantity(nextQuantity);
                    trackPaidTailgateEvent("ticket_type_selected", {
                      tailgateId: detail.id,
                      hostId: detail.hostId,
                      ticketTypeId: selectedTicketType.id,
                      price: selectedTicketType.priceCents / 100,
                      quantity: nextQuantity,
                      dedupeKey: `selection:${detail.id}:${selectedTicketType.id}:${nextQuantity}`
                    });
                  }}
                  disabled={ticketQuantity <= 1}
                >
                  -
                </button>
                <strong>{ticketQuantity}</strong>
                <button
                  type="button"
                  className="secondary-button"
                  aria-label="Increase ticket quantity"
                  onClick={() => {
                    const nextQuantity = Math.min(maxSelectableQuantity, ticketQuantity + 1);
                    setTicketQuantity(nextQuantity);
                    trackPaidTailgateEvent("ticket_type_selected", {
                      tailgateId: detail.id,
                      hostId: detail.hostId,
                      ticketTypeId: selectedTicketType.id,
                      price: selectedTicketType.priceCents / 100,
                      quantity: nextQuantity,
                      dedupeKey: `selection:${detail.id}:${selectedTicketType.id}:${nextQuantity}`
                    });
                  }}
                  disabled={ticketQuantity >= maxSelectableQuantity}
                >
                  +
                </button>
              </div>
            </div>
          </div>
          {selectedTicketTypeAvailabilityMessage ? (
            <div className="tailgate-details-ticket-availability tailgate-details-sticky-cart-availability" aria-live="polite">
              {selectedTicketTypeAvailabilityMessage}
            </div>
          ) : null}
          <div className="tailgate-details-sticky-cart-summary">
            <div className="tailgate-details-sticky-cart-copy" aria-live="polite" aria-atomic="true">
              <p className="tailgate-details-sticky-cart-kicker">Total</p>
              <strong>{ticketTotalLabel ?? formatCurrencyFromCents(selectedTicketPriceCents)}</strong>
              <span>
                {selectedTicketType.name} · {formatCurrencyFromCents(selectedTicketPriceCents)} each
              </span>
              {selectedTicketTypeUrgency ? (
                <p className="tailgate-details-sticky-cart-urgency">{selectedTicketTypeUrgency}</p>
              ) : null}
            </div>
            <div className="tailgate-details-sticky-cart-action">
              {!user ? (
                <button
                  type="button"
                  className="primary-button tailgate-details-sticky-cart-button"
                  onClick={() =>
                    navigate(
                      `/login?mode=login&redirect=${encodeURIComponent(
                        `/tailgates/${encodeURIComponent(detail.id)}`
                      )}`
                    )
                  }
                >
                  Sign in to buy tickets
                </button>
              ) : (
                <button
                  type="button"
                  className="primary-button tailgate-details-sticky-cart-button"
                  onClick={() => void handleCheckoutPress()}
                  disabled={
                    isCheckoutLoading || isSoldOut || isTicketSalesClosed || !canPurchaseTickets
                  }
                >
                  {isCheckoutLoading ? "Preparing checkout..." : purchaseCtaLabel}
                </button>
              )}
            </div>
          </div>
          {checkoutError ? (
            <div
              className="tailgate-details-sticky-cart-alert"
              role="alert"
              aria-live="assertive"
            >
              <p className="tailgate-details-sticky-cart-alert-title">{checkoutAlertTitle}</p>
              <p className="tailgate-details-ticket-error tailgate-details-sticky-cart-error">
                {checkoutError}
              </p>
            </div>
          ) : null}
        </div>
      </div>
    ) : null;

  const checkoutLoadingOverlay = isCheckoutLoading ? (
    <div className="page-loading-overlay" aria-live="polite" aria-busy="true">
      <div className="page-loading-overlay-card">
        <div className="page-loading-spinner" aria-hidden="true" />
        <p>Preparing Stripe checkout...</p>
      </div>
    </div>
  ) : null;

  if (isEmbeddedMapPanel) {
    return (
      <main className="tailgate-details-embedded">
        {pageContent}
        {cancelTailgateModal}
        {checkoutLoadingOverlay}
      </main>
    );
  }

  if (!user) {
    return (
      <>
        <PublicTopNav />
        <main className="tailgate-details-public-shell">
          {pageContent}
          {cancelTailgateModal}
          {checkoutLoadingOverlay}
        </main>
        {stickyCartBar}
      </>
    );
  }

  return (
    <AppShell
      beforeHeader={
        !loading && !error && canManageGuestInvites && (detail?.draftInvitees?.length ?? 0) > 0 ? (
          <section className="tailgate-unsent-invites-banner" role="status">
            <div>
              <strong>{detail?.draftInvitees?.length} invitation{detail?.draftInvitees?.length === 1 ? " has" : "s have"} not been sent</strong>
              <p>These guests are saved in your queue and have not been notified. Review the list and send invitations when you’re ready.</p>
            </div>
            <button type="button" className="primary-button" onClick={scrollToInvites}>
              Review &amp; send invitations
            </button>
          </section>
        ) : null
      }
      header={
        <div className="simple-header">
          <h1>{isHostUser ? "Manage Tailgate" : "Tailgate Details"}</h1>
        </div>
      }
    >
      {pageContent}
      {cancelTailgateModal}
      {stickyCartBar}
      {checkoutLoadingOverlay}
    </AppShell>
  );
}
