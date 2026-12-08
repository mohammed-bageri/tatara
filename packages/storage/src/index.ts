/**
 * @tatara/storage: the Storage contract, the local driver, keys, upload validation (declared and
 * content), direct uploads and orphan reconciliation. Drivers: `@tatara/storage/s3`, `@tatara/storage/gcs`.
 */

export {
	type ContentCheckOptions,
	type ContentErrorCode,
	type ContentResult,
	type DetectedType,
	detectFileType,
	type ImageDimensions,
	imageDimensions,
	typeMatches,
	type UploadPolicy,
	validateUploadContent,
} from "./content.ts";

export {
	organizationIdFromKey,
	publicUrl,
	sanitizeFileName,
	type UploadContextBase,
	type UploadContextEntry,
	type UploadContextHandler,
	type UploadContextHandlers,
	type UploadKeyArgs,
	type UploadKeys,
	type UploadKeysOptions,
	uploadKeys,
} from "./keys.ts";
export { localStorage } from "./local.ts";
export {
	type FindOrphansOptions,
	findOrphanObjects,
	type OrphanObject,
	type ReconcileSummary,
	reconcileOrphanObjects,
	type StorageObjectStore,
} from "./reconcile.ts";
export {
	assertKey,
	type BucketStorage,
	type ByteRange,
	type CopyOptions,
	collect,
	DEFAULT_URL_EXPIRY_SECONDS,
	type DownloadUrlOptions,
	type ListPage,
	type ListPageOptions,
	listObjects,
	type MultipartUpload,
	type MultipartUploadOptions,
	type MultipartUploads,
	type ObjectInfo,
	type ObjectsOptions,
	type PutStreamOptions,
	type Storage,
	type StoredObject,
	type StreamBody,
	type StreamingStorage,
	type UploadedPart,
	type UploadForm,
	type UploadFormOptions,
	type UploadUrlOptions,
} from "./storage.ts";
export {
	looksLikeSvg,
	type SvgErrorCode,
	type SvgOptions,
	type SvgResult,
	validateSvg,
} from "./svg.ts";
export {
	createUploadForm,
	type FinalizeOptions,
	type FinalizeResult,
	finalizeUpload,
	QUARANTINE_PREFIX,
	quarantineKey,
	type UploadFormRequest,
} from "./uploads.ts";
export {
	buildConstraintsFromRequirement,
	contentDispositionFor,
	type FileConstraints,
	type FileValidationErrorCode,
	formatBytes,
	getExpectedMimeTypes,
	getFileExtension,
	INLINE_IMAGE_MIME_TYPES,
	MIME_TYPE_MAP,
	mimeTypeMatchesExtension,
	type ValidationResult,
	validateFileUpload,
} from "./validation.ts";
