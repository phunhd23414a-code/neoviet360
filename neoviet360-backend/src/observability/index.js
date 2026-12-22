"use strict";

// Public surface of the observability package. See docs/OBSERVABILITY.md.

const context = require("./context");
const { logger, setLogSink } = require("./logger");
const { redactValue, redactString } = require("./redact");
const { registry, createRegistry, metricsHandler } = require("./metrics");
const { createExporter } = require("./otlp");
const { requestObservability } = require("./middleware");

module.exports = {
  logger,
  setLogSink,
  redactValue,
  redactString,
  registry,
  createRegistry,
  metricsHandler,
  createExporter,
  requestObservability,
  outgoingHeaders: context.outgoingHeaders,
  currentTraceparent: context.currentTraceparent,
  getContext: context.getContext,
  runWithContext: context.runWithContext,
  parseTraceparent: context.parseTraceparent
};
