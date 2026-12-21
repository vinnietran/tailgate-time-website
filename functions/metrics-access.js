"use strict";

const { HttpsError } = require("firebase-functions/v2/https");

// A client can edit its profile. Only server-issued claims authorize the
// additional private fields returned by these read-only callables.
function requireMetricsViewer(request) {
  if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in to view metrics.");
  const token = request.auth.token;
  if (token?.admin !== true && token?.metricsViewer !== true) {
    throw new HttpsError("permission-denied", "Verified metrics access is required.");
  }
}

module.exports = { requireMetricsViewer };
