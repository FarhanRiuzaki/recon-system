// API contract for the backend: one JSON Schema (draft 2020-12) per zod contract in packages/shared/src/contracts/*, written
// to docs/api/schemas/<Name>.json with zod's own z.toJSONSchema. Request schemas (names ending in Body or Query) are
// emitted as the client sends them (fields with a default are optional); every other schema as the server answers.
// Page answers and the two answer shapes no screen parses are composed below from the contracts.
// It also rewrites the activity action table in docs/api/README.md (between the actions:start/end markers) from the
// action vocabulary (ACTION_LABEL) and the before/after shapes below.
// Usage: bun run api:schemas (rewrites the folder and the table). src/test/api-contract.test.ts fails when either drifts.
// Limits: refinements across fields (date range, CreateUserBody password/invite, UpdateRoleBody add/remove) and the
// permission catalog check are code, not JSON Schema; docs/api/README.md states them.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { ACTION_LABEL } from "@starterkit/shared/audit";
import * as audit from "@starterkit/shared/contracts/audit";
import * as auth from "@starterkit/shared/contracts/auth";
import * as common from "@starterkit/shared/contracts/common";
import * as dashboard from "@starterkit/shared/contracts/dashboard";
import * as me from "@starterkit/shared/contracts/me";
import * as importReport from "@starterkit/shared/contracts/import-report";
import * as importZip from "@starterkit/shared/contracts/import-zip";
import * as imports from "@starterkit/shared/contracts/imports";
import * as inbox from "@starterkit/shared/contracts/inbox";
import * as reports from "@starterkit/shared/contracts/reports";
import * as projects from "@starterkit/shared/contracts/projects";
import * as rbac from "@starterkit/shared/contracts/rbac";
import * as approvals from "@starterkit/shared/contracts/approvals";
import * as breaks from "@starterkit/shared/contracts/breaks";
import * as workflows from "@starterkit/shared/contracts/workflows";
import * as recon from "@starterkit/shared/contracts/recon";
import * as reconCategories from "@starterkit/shared/contracts/recon-categories";
import * as results from "@starterkit/shared/contracts/results";
import * as sources from "@starterkit/shared/contracts/sources";
import * as spaces from "@starterkit/shared/contracts/spaces";
import * as users from "@starterkit/shared/contracts/users";
import * as integrations from "@starterkit/shared/contracts/integrations";

export const SCHEMA_DIR = path.resolve(import.meta.dirname, "../../../docs/api/schemas");

/** `Page<T>` (contracts/common.ts) for one item schema. */
const pageOf = (item: z.ZodType) => z.object({
  items: z.array(item),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int(),
  totalCapped: z.boolean().optional(),
});

const COMPOSED = {
  UserPage: pageOf(users.UserRowDto),
  RoleOptionPage: pageOf(rbac.RoleOption),
  SessionPage: pageOf(me.SessionDto),
  TrustedDevicePage: pageOf(me.TrustedDeviceDto),
  SavedViewPage: pageOf(me.SavedViewDto),
  RolePage: pageOf(rbac.RoleDto),
  PermissionPage: pageOf(rbac.PermissionDto),
  ActivityPage: pageOf(audit.ActivityDto),
  AuthLogPage: pageOf(audit.AuthLogDto),
  InboxFilePage: pageOf(inbox.InboxFileDto),
  ImportFeedPage: pageOf(imports.ImportFeedRowDto),
  ImportRunPage: pageOf(imports.ImportRunDto),
  ImportCheckPage: pageOf(imports.ImportCheckDto),
  ImportHistoryPage: pageOf(imports.ImportHistoryDto),
  ImportMonitorReconPage: pageOf(imports.ImportMonitorReconDto),
  ImportMonitorFeedPage: pageOf(imports.ImportMonitorFeedRowDto),
  ReportTemplatePage: pageOf(reports.ReportTemplateDto),
  ReportVersionPage: pageOf(reports.ReportVersionDto),
  ReportFilePage: pageOf(reports.ReportFileDto),
  ReportPage: pageOf(reports.ReportDto), ReportDestinationPage: pageOf(reports.ReportDestinationDto), ReportDatabasePage: pageOf(reports.ReportDatabaseDto), ReportSendPage: pageOf(reports.ReportSendDto),
  ProjectPage: pageOf(projects.ProjectDto),
  LibraryPage: pageOf(workflows.LibraryRowDto),
  UsedByPage: pageOf(workflows.UsedByRowDto),
  SpacePage: pageOf(spaces.SpaceRowDto),
  SpaceMemberPage: pageOf(spaces.SpaceMemberDto),
  SpaceRolePage: pageOf(spaces.SpaceRoleDto),
  SpaceCandidatePage: pageOf(spaces.SpaceCandidateDto),
  UserSpacePage: pageOf(spaces.UserSpaceDto),
  SourcePage: pageOf(sources.SourceRowDto),
  SourceFilePage: pageOf(sources.SourceFileDto),
  SourceSnapshotPage: pageOf(sources.SourceSnapshotDto),
  QuarantinePage: pageOf(sources.QuarantineRowDto),
  SourceRecordPage: pageOf(sources.SourceRecordDto),
  SourcePullPage: pageOf(sources.SourcePullDto),
  SourceVersionPage: pageOf(sources.SourceVersionRowDto),
  ApprovalPage: pageOf(approvals.ApprovalRowDto),
  BreakPage: pageOf(breaks.BreakRowDto),
  BreakItemPage: pageOf(breaks.BreakItemDto),
  SignoffPage: pageOf(recon.SignoffRowDto),
  ReconPage: pageOf(recon.ReconRowDto),
  ReconCategoryPage: pageOf(reconCategories.ReconCategoryDto),
  ConnectorPage: pageOf(integrations.ConnectorRowDto),
  ConnectorCallPage: pageOf(integrations.ConnectorCallRowDto),
  ActionRunPage: pageOf(breaks.ActionRunRowDto),
  PostingGroupPage: pageOf(integrations.PostingGroupRowDto),
  ReconVersionPage: pageOf(recon.ReconVersionRowDto),
  ReconRunPage: pageOf(recon.ReconRunDto),
  ReconRunItemPage: pageOf(recon.ReconRunItemDto),
  ReconSimChangePage: pageOf(recon.ReconSimChangeDto),
  ResultPage: pageOf(results.ResultRowDto),
  OkDto: z.object({ ok: z.literal(true) }),
  TemporaryPasswordDto: z.object({ temporaryPassword: z.string() }),
};

/** File name → file text, for every zod schema the contract modules export plus the composed ones. */
export function apiSchemas(): Record<string, string> {
  const named = [approvals, audit, auth, breaks, workflows, integrations, common, dashboard, imports, importReport, importZip, inbox, me, reports, projects, rbac, recon, reconCategories, results, sources, spaces, users, COMPOSED].flatMap((m) => Object.entries(m));
  const out: Record<string, string> = {};
  for (const [name, schema] of named) {
    if (!(schema instanceof z.ZodType)) continue;
    const file = `${name}.json`;
    if (file in out) throw new Error(`two contracts are named ${name}`);
    const { $schema, ...json } = z.toJSONSchema(schema, { io: /(Body|Query)$/.test(name) || name === "BulkUserFilter" || name === "BulkReconFilter" ? "input" : "output" });
    out[file] = `${JSON.stringify({ $schema, title: name, ...json }, null, 2)}\n`;
  }
  return out;
}

/** Target type and before / after of each activity action, as the routes record them ("–" = null). */
export const ACTION_SHAPES: Record<string, [target: string, before: string, after: string]> = {
  "user.create": ["user", "–", "the new user ([UserDto](schemas/UserDto.json)) + `invited: boolean`"],
  "user.update": ["user", "changed fields only, of `name`, `username`, `email`, `roles`", "the same fields, new values"],
  "user.activate": ["user", "`{ isActive: false }`", "`{ isActive: true }`"],
  "user.deactivate": ["user", "`{ isActive: true }`", "`{ isActive: false }`"],
  "user.delete": ["user", "the user ([UserDto](schemas/UserDto.json))", "–"],
  "user.assign_role": ["user", "`{ roles }`", "`{ roles }` (bulk assign)"],
  "user.reset_password": ["user", "–", "– (the temporary password is never recorded)"],
  "user.session_end": ["user", "–", "`{ session: device }`"],
  "user.device_revoke": ["user", "–", "`{ device: label }`"],
  "role.create": ["role", "–", "`{ name, added: permissions, removed: [] }`"],
  "role.update": ["role", "`{ name }` (before)", "`{ name, added, removed }` (effective change only)"],
  "role.delete": ["role", "`{ name, permissions }`", "–"],
  "permission.create": ["permission (id and label: the new names, comma-joined)", "–", "`{ created: names }`"],
  "me.update": ["user (self)", "`{ name, email }`", "`{ name, email }`"],
  "me.password": ["user (self)", "–", "–"],
  "me.connect": ["user (self)", "–", "`{ provider }`"],
  "me.disconnect": ["user (self)", "`{ provider }`", "–"],
  "me.session_end": ["session (label: device)", "–", "–"],
  "me.device_revoke": ["device (label: device)", "–", "–"],
  "me.2fa_setup": ["user (self)", "–", "– (the secret is never recorded)"],
  "me.2fa_enable": ["user (self)", "–", "– (recovery codes are never recorded)"],
  "me.2fa_disable": ["user (self)", "–", "–"],
  "project.create": ["project", "–", "the new project ([ProjectDto](schemas/ProjectDto.json))"],
  "project.update": ["project", "changed fields only, of `name`, `description`, `status`", "the same fields, new values"],
  "project.delete": ["project", "the project ([ProjectDto](schemas/ProjectDto.json))", "–"],
  "space.create": ["space", "–", "the new space ([SpaceDto](schemas/SpaceDto.json))"],
  "space.update": ["space", "changed fields only, of `name`, `status`", "the same fields, new values"],
  "space.member_set": ["space", "`{ user: { id, name }, roles }` (`[]` for a new member)", "`{ user: { id, name }, roles }`"],
  "space.member_remove": ["space", "`{ user: { id, name }, roles }`", "–"],
  "source.create": ["source", "–", "`{ code, name, kind, copiedFrom? }` (`copiedFrom` = `{ id, code, version }` of the source a duplicate was made from, `version` the one whose spec it copied or null)"],
  "source.connection_set": ["source", "`{ engine, options }` (null for the first)", "`{ engine, options }` (never the credential)"],
  "source.lookup_connection_create": ["source", "–", "`{ id, engine, options, from, tlsOff? }` (`from` = the connection whose password it reuses, or null; `tlsOff` = `{ host }` when TLS is off to another machine; never the credential)"],
  "source.version_create": ["source", "–", "`{ version, from }` (`from` = the published version copied, or null)"],
  "source.version_update": ["source", "`{ version, specHash }`", "`{ version, specHash }`"],
  "source.version_submit": ["source", "–", "`{ version, specHash }`"],
  "source.version_approve": ["source", "–", "`{ version, specHash, retired, amountUnit? }` (`retired` = the version it replaced, or null; `amountUnit` = `{ before, after }` (`major`/`minor`) when the amount's unit changed)"],
  "source.version_reject": ["source", "–", "`{ version, comment }`"],
  "source.share": ["source", "–", "`{ space: { id, code, name } }`"],
  "source.unshare": ["source", "`{ space: { id, code, name } }`", "–"],
  "source.discard": ["source", "`{ code, name, kind }`", "–"],
  "source.delete": ["source", "`{ code, name, kind, publishedVersion, records }` (`publishedVersion` null when none was published; `records` = how many went with it)", "–"],
  "source.rename": ["source", "`{ code, name }` (what changed only)", "`{ code, name }` (what changed only)"],
  "source.run": ["source", "–", "`{ businessDate }` (the snapshot date pulled again, or null for a pull or scan)"],
  "source.rollback": ["source", "–", "`{ pullId, startedAt, pulls }` (the pull rolled back from, when it started, and how many pulls that stored rows it covers)"],
  "inbox.upload": ["space", "–", "`{ folder, name, size, sha256 }`"],
  "inbox.folder_create": ["space", "–", "`{ folder }`"],
  "inbox.folder_delete": ["space", "`{ folder }`", "–"],
  "inbox.file_delete": ["space", "`{ folder, name, size }`", "–"],
  "report.template.create": ["report", "–", "`{ name, configId, kind }` (the template and its draft version 1)"],
  "report.version.create": ["report", "–", "`{ version, from }` (`from` = the version copied)"],
  "report.version.save": ["report", "`{ version, spec }`", "`{ version, spec }`"],
  "report.version.discard": ["report", "`{ version }`", "–"],
  "report.version.submit": ["report", "–", "`{ version, status }` (`active` at once; entries before 11 Dec 2026 also hold `official`, and `waiting` for a checker)"],
  "report.version.approve": ["report", "–", "`{ version, note }` (written until 11 Dec 2026, when report approvals ended)"],
  "report.version.reject": ["report", "–", "`{ version, note }` (written until 11 Dec 2026)"],
  "report.template.rename": ["report", "`{ name }`", "`{ name }`"],
  "report.template.delete": ["report", "`{ name, configId }`", "–"],
  "report.template.retire": ["report", "–", "`{ name }`"],
  "report.destination.create": ["report_destination", "–", "`{ name, engine, host, port, user, tls, auth, connectTimeoutSeconds, hostKey }` (never the password or key)"],
  "report.destination.update": ["report_destination", "the changed settings", "the changed settings; `password: true` / `privateKey: true` when the secret was replaced"],
  "report.database.create": ["report_database", "–", "`{ name, engine, host, port, database, user, options }` (`tlsOff: true` without TLS; never the password)"],
  "report.database.update": ["report_database", "the changed settings", "the changed settings; `password: true` when the password was replaced"],
  "report.database.delete": ["report_database", "`{ name, engine, host, port, database, user }`", "–"],
  "report.destination.delete": ["report_destination", "`{ name, engine, host, port, user }`", "–"],
  "report.delivery": ["report", "`{ mode, connection, folder }`", "`{ mode, connection, folder }` (`connection` = its name)"],
  "report.send": ["report", "–", "`{ sendId, fileId, from, to, connection, path }` (Send again; the app's own sends at sign-off are in the report's sends, not here)"],
  "report.create": ["report", "–", "`{ name, templateId, template }` (the design it uses)"],
  "report.rename": ["report", "`{ name }`", "`{ name }`"],
  "report.delete": ["report", "`{ name, templateId }`", "–"],
  "report.make": ["report", "–", "`{ fileId, version, from, to, format, masking }` (`retry` when a failed file is made again, `sample` for a Test; entries before 11 Dec 2026 name a `runId` and target the design)"],
  "report.download": ["report", "–", "`{ fileId, version, from, to, format, masking, sha256 }`"],
  "recon.create": ["recon", "–", "`{ code, name, categoryId, categoryName, version, specHash }` (the recon with its Recon category and its draft version 1)"],
  "recon.category_set": ["recon", "`{ categoryId, categoryName }` (null = Uncategorized)", "`{ categoryId, categoryName }` (null = Uncategorized)"],
  "recon_category.create": ["recon_category", "–", "`{ name, description, position }`"],
  "recon_category.update": ["recon_category", "changed fields only, of `name`, `description`", "the same fields, new values"],
  "recon_category.reorder": ["recon_category", "`{ order }` (every category's name, in the order before; one entry for the whole catalog, target id `order`)", "`{ order }` (the same names, in the new order)"],
  "recon_category.delete": ["recon_category", "`{ name, description, position }`", "–"],
  "recon.version_create": ["recon", "–", "`{ version, from }` (`from` = the published version copied)"],
  "recon.version_update": ["recon", "`{ version, specHash }`", "`{ version, specHash }`"],
  "recon.version_submit": ["recon", "–", "`{ version, specHash }`"],
  "recon.version_approve": ["recon", "–", "`{ version, specHash, retired, reopened? }` (`retired` = the version it replaced, or null; `reopened` = not-required items opened again when a version that is not one-way replaced a one-way one, DEC-055)"],
  "recon.version_reject": ["recon", "–", "`{ version, comment }`"],
  "recon.discard": ["recon", "`{ code, name }`", "–"],
  "recon.version_discard": ["recon", "`{ version }`", "–"],
  "break.assign": ["break (the item; label its reference)", "`{ assignee, state }`", "`{ assignee, state }` (assignee null = back to Unassigned)"],
  "break.take": ["break", "`{ assignee, state }`", "`{ assignee, state }` (the caller)"],
  "break.state": ["break", "`{ state }`", "`{ state }` (investigating or pending_external)"],
  "break.match": ["break", "`{ state }`", "`{ resolution, items (side, ref), proposedBy?, note? }`"],
  "break.close": ["break", "`{ state }`", "`{ resolution, note }` (DUPLICATE or NO_ACTION)"],
  "break.request": ["break", "`{ state }`", "`{ kind, note, items? }` (force_match, unmatch or write_off; items = the other items of a force match)"],
  "break.approve": ["break", "`{ level }`", "`{ kind, level, of, note? }`; the last level adds `final` and what the change did (`resolution`, `items` or `unmatched`)"],
  "break.reject": ["break", "`{ level }`", "`{ kind, note, requestedBy }`"],
  "break.override": ["break", "`{ level }`", "`{ kind, reason }` and what the change did (`resolution`, `items` or `unmatched`)"],
  "break.cancel": ["break", "`{ level }`", "`{ kind }`"],
  "workflow.create": ["workflow", "—", "`{ name, levels }`"],
  "workflow.save": ["workflow", "—", "`{ version, from? }` (a new draft) or `{ version, levels }`"],
  "workflow.submit": ["workflow", "—", "`{ version }`"],
  "workflow.publish": ["workflow", "—", "`{ version, comment?, override? }`"],
  "workflow.reject": ["workflow", "—", "`{ version, comment }`"],
  "workflow.discard": ["workflow", "`{ version }`", "—"],
  "workflow.archive": ["workflow", "`{ archived: false }`", "`{ archived: true }`"],
  "integration.create": ["connector", "—", "`{ name, operations }`"],
  "integration.save": ["connector", "—", "`{ version, from? }` (a new draft) or `{ version, operations }`"],
  "integration.submit": ["connector", "—", "`{ version }`"],
  "integration.publish": ["connector", "—", "`{ version, comment?, override? }`"],
  "integration.reject": ["connector", "—", "`{ version, comment }`"],
  "integration.discard": ["connector", "`{ version }`", "—"],
  "integration.secrets": ["connector", "—", "`{ environment, replaced }` (the names of the values replaced, never the values)"],
  "integration.disable": ["connector", "`{ disabled: false }`", "`{ disabled: true, reason }`"],
  "integration.enable": ["connector", "`{ disabled: true }`", "`{ disabled: false }`"],
  "integration.try": ["connector", "—", "`{ operation, outcome, status, externalId }` (no body, no response)"],
  "integration.token_check": ["connector", "—", "`{ environment, ok }`"],
  "integration.call_reveal": ["connector_call", "—", "`{ connectorId, operation }` (who read the full request and response; never its content)"],
  "rules.save": ["approval_rules", "—", "`{ version, from? }` (a new draft) or `{ version, rules }`"],
  "rules.submit": ["approval_rules", "—", "`{ version }`"],
  "rules.publish": ["approval_rules", "—", "`{ version, comment?, override? }`"],
  "rules.reject": ["approval_rules", "—", "`{ version, comment }`"],
  "rules.discard": ["approval_rules", "`{ version }`", "—"],
  "day.prepare": ["recon", "`{ stage }`", "`{ date, stage }` (prepared)"],
  "day.sign": ["recon", "`{ stage }`", "`{ date, stage }` (signed)"],
  "recon.run": ["recon", "–", "`{ runId, version, from, to }` (the published version run over business dates from–to)"],
  "recon.run_rollback": ["recon", "–", "`{ runId, startedAt, runs, rerunId, version, from, to }` (the run rolled back, when it started, how many live runs from it on, and the rerun of the published version over their dates from–to)"],
  "recon.result_columns": ["recon", "`{ columns }` (null = the default columns)", "`{ columns }` (null = back to the default columns)"],
  "recon.simulate": ["recon", "–", "`{ runId, version, specHash, from, to }` (the draft simulated over business dates from–to)"],
  "import.feed_create": ["import_feed", "–", "`{ name, spec }`"],
  "import.feed_update": ["import_feed", "changed fields only, of `name`, `spec`", "the same fields, new values"],
  "import.feed_delete": ["import_feed", "`{ name, spec }`", "–"],
  "import.table_create": ["import_feed", "–", "`{ table, statements }` (the table created in the staging database and the DDL it ran)"],
  "import.table_adopt": ["import_feed", "–", "`{ table }` (an existing staging table that matches the feed)"],
  "import.table_column": ["import_feed", "–", "`{ table, column }` (the nullable column added to the table and the feed)"],
  "import.table_revisions": ["import_feed", "–", "`{ table, column }` (deleted_at added to the staging table: Prepare for revisions)"],
  "import.table_members": ["import_feed", "–", "`{ table, column }` (source_member added to a zip package's staging table: Prepare for zip members)"],
  "import.table_dedupe": ["import_feed", "`{ table, dedupe }`", "`{ table, dedupe }` (the new key; its unique index replaced the old one)"],
  "import.feed_schedule": ["import_feed", "`{ on }`", "`{ on }`"],
  "import.run": ["import_feed", "–", "`{ jobId, dates, dryRun, load, retry, revise, held }` (the dates asked, oldest first, by what the run plans to do with each; what it did is its run row and its checks)"],
  "import.rerun": ["import_feed", "–", "`{ date, historyIds }` (the IMPORTED or FAILED batches set to RERUN)"],
  "import.retry": ["import_feed", "–", "`{ date, historyIds }` (the FAILED batches released)"],
  "import.release": ["import_feed", "–", "`{ runId }` (a stuck run closed as crashed) or `{ date, historyIds }` (a stale PROCESSING batch released)"],
  "import.connection_save": ["import_connection", "`{ host, port, database, user, tls, … }` (null for the first; never the password)", "the same fields, new values; `password` (masked) when it was replaced"],
  "import.file_connection_save": ["import_feed", "`{ engine, host, port, user, tls, auth, connectTimeoutSeconds, hostKey }`, changed fields only (null for the first; never the password or key)", "the same fields, new values (`hostKey`: the SFTP host key's fingerprint pinned); `password` or `privateKey` (masked) when replaced; `zipPassword` (masked) when a zip password is set or removed"],
};

export const README = path.join(path.dirname(SCHEMA_DIR), "README.md");
const MARK = /(<!-- actions:start -->\n)[\s\S]*?(<!-- actions:end -->)/;

/** The action table: one row per action of ACTION_LABEL, in that order. */
export function actionTable(): string {
  const rows = Object.entries(ACTION_LABEL).map(([action, label]) => {
    const shape = ACTION_SHAPES[action];
    if (!shape) throw new Error(`no ACTION_SHAPES entry for ${action}`);
    return `| \`${action}\` | ${label} | ${shape.join(" | ")} |`;
  });
  return ["| Action | Label | Target | `before` | `after` |", "|---|---|---|---|---|", ...rows, ""].join("\n");
}

/** README text with the action table regenerated. */
export const withActionTable = (md: string) => md.replace(MARK, (_, start: string, end: string) => `${start}${actionTable()}${end}`);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = apiSchemas();
  rmSync(SCHEMA_DIR, { recursive: true, force: true });
  mkdirSync(SCHEMA_DIR, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(SCHEMA_DIR, file), text);
  writeFileSync(README, withActionTable(readFileSync(README, "utf8")));
  console.log(`${Object.keys(files).length} schemas → ${path.relative(process.cwd(), SCHEMA_DIR)}; action table → ${path.relative(process.cwd(), README)}`);
}
