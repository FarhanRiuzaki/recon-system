// Public API of the ingest module: the pure parts the sources module calls (parse, type, map, derive, profile), the file reader (readRows: the Import file feeds read their files with it), the
// preview of a sample, the source database connectors and the file inbox check; the pipeline's job handlers and a
// source's schedule; the signed amount the engine reads (signedAmount); its routes; the one source health rule and the
// read model the sources screens show (sourceStates); the source lookups' runner (lookupRunner, spec 2026-12-01); a source's rows counted through its steps (tallyRows, Count all rows); the sources' deliveries on time or late (deliveryCounts, the dashboard); the seams later plans fill (ingestHooks); and the connection refusals pulls met (pullRefusals, Import Monitoring).
export { celCompiler, compileDerive, type Compiled, type ExtraFunction, runCompiled, runDerive } from "./cel";
export {
  CATALOG_COUNT_CAP, CATALOG_DATABASES_MAX, CATALOG_TABLES_PAGE, type CatalogTable, checkLookupSelect, checkReadySelect, checkSelect, type Column, type Connector, ConnectorError, type ConnectorErrorKind, connectorFor, DEFAULT_DATABASE, type From, lookbackOf,
  fromTableOf, HOSTNAME_MISMATCH_CODES, NO_TLS_CODES, type Row, type Secret, within, withServerText,
} from "./connectors";
export { ingestController } from "./controller";
export { emptyTally, type FunnelTally, tallyRows } from "./funnel";
export { rawHashOf } from "./copy";
export { type HealthSource, type SourceHealth, sourceHealth } from "./health";
export { detect, type DetectOutcome, type Sample, sampleOfFile, sniffKind } from "./detect";
export { inboxFile, inboxFolder, inboxProbe } from "./inbox";
export { businessDateOf, type Calendar, type CalendarData, type CoreRecord, fileDateOf, makeCalendar, signedAmount, toRecord, specCelError } from "./map";
export { type ParsedLine, parseDelimited, parseText } from "./parse";
export { readRows } from "./read";
export { decodeStream } from "./decode";
export { type ColumnProfile, profile } from "./profile";
export { previewRows, previewSample, previewStream } from "./preview";
export { keyOutOfRange, type LookupConnection, lookupFailed, lookupRunner, type LookupRunner, lookupTimeoutText } from "./lookup";
export { type PullRefusals, pullRefusals, type PullWindow } from "./refusals";
export { quarantineRows, rawRows, records, sourceCursors, sourceDeliveries, sourceFiles, sourcePulls, sourceSnapshots } from "./schema";
export { deadlineOn, type DeliveryTally, endOfDay, previousBusinessDay, todayIn } from "./rules";
export { currentRecord, deliveryCounts, type DeliverySource, type HealthInputs, ingestHandlers, ingestHooks, lastArrivals, lastPulls, listTrends, recountDays, scheduleSource, type SourceState, sourceDays, sourceStates, unscheduleSource } from "./service";
export { dispatchSources, dropSourceCrons } from "./schedule";
