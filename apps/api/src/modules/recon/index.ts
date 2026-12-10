// Public API of the recon module: its routes, its tables (the engine reads a config's published version), the spec
// check the engine reuses, and which published recons read a source's fields (the sources module refuses a source
// version that drops one, Plan 3 A4), a draft's simulation (the engine readies it and marks it simulated), the Operation result columns the engine's results read,
// and the Recon categories (DEC-067): the catalog, the recons of a set of sources with their category (Import
// Monitoring, read inside the caller's space scope), and the sources list's category filter and counts.
export { reconController } from "./controller";
export { checkReconSpec, usedFields } from "./rules";
export { reconCategories, reconConfigs, reconConfigVersions, reconResultColumns, reconSourceUses } from "./schema";
export { type ReconOfSource, reconCategoryList, reconsOfSources, sourceCategoryCounts, sourceCategoryFilter, sourceReconFilter } from "./categories";
export { type ResultColumnsOf, resultColumnsOf } from "./result-columns";
export { discardDraft, draftToSimulate, markSimulated, reconHealthInputs, reconsReadingSource, reconsUsingFields, reconsUsingSource, reconsUsingSources } from "./service";
