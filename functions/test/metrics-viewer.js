"use strict";

const { createHash } = require("node:crypto");
const owners = require("../metrics-owner.json");

// Register a synthetic project in the isolated test process only.
function viewerFor(uid) {
  const aud = "demo-" + uid;
  const email = "owner@example.test";
  owners[aud] = createHash("sha256").update(JSON.stringify([aud, uid, email])).digest("hex");
  return { uid, token: { aud, email, metricsViewer: true } };
}

module.exports = { viewerFor };
