"use strict";

const { createHash } = require("node:crypto");
const { HttpsError } = require("firebase-functions/v2/https");
const owners = require("./metrics-owner.json");

// The callable verifies the ID token. Bind its audience, UID and email to
// one account per project without committing the account identifiers.
function isMetricsOwner({ uid, token }) {
  if (token?.metricsViewer !== true || typeof token.email !== "string" ||
      typeof token.aud !== "string" || !Object.hasOwn(owners, token.aud)) return false;
  const identity = JSON.stringify([token.aud, uid, token.email.trim().toLowerCase()]);
  return createHash("sha256").update(identity).digest("hex") === owners[token.aud];
}

function requireMetricsViewer(request) {
  if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in to view metrics.");
  if (!isMetricsOwner(request.auth)) {
    throw new HttpsError("permission-denied", "Verified metrics access is required.");
  }
}

module.exports = { requireMetricsViewer };
