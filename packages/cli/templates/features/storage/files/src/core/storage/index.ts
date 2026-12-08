import { S3Client } from "@aws-sdk/client-s3";
import { type BucketStorage, localStorage, type StreamingStorage } from "@tatara/storage";
import { s3Storage } from "@tatara/storage/s3";
import { env } from "#core/config/env";

export type { BucketStorage, Storage, StreamingStorage } from "@tatara/storage";

export const s3 = new S3Client({
	region: env.S3_REGION,
	...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
	forcePathStyle: env.S3_FORCE_PATH_STYLE,
	...(env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
		? { credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY } }
		: {}),
});

/** env.ts refuses to start without the chosen driver's bucket; this only narrows the type. */
function bucket(name: string | undefined, key: string): string {
	if (!name) throw new Error(`${key} is required for STORAGE_DRIVER=${env.STORAGE_DRIVER}`);
	return name;
}

/** GCS loads @google-cloud/storage on demand: install it only when you use the gcs driver. */
async function gcs(): Promise<BucketStorage> {
	const { gcsClient, gcsStorage } = await import("@tatara/storage/gcs");
	const client = await gcsClient({
		projectId: env.GCS_PROJECT_ID,
		keyFile: env.GCS_KEY_FILE,
		credentials: env.GCS_CREDENTIALS,
	});
	return gcsStorage({ client, bucket: bucket(env.GCS_BUCKET, "GCS_BUCKET") });
}

const drivers: Record<typeof env.STORAGE_DRIVER, () => StreamingStorage | Promise<BucketStorage>> = {
	// local development: the bucket is created on first write
	s3: () => s3Storage({ client: s3, bucket: bucket(env.S3_BUCKET, "S3_BUCKET"), createBucket: env.NODE_ENV === "development" }),
	gcs,
	local: () => localStorage(env.STORAGE_LOCAL_DIR),
};

/**
 * Object storage for modules; pick the driver with STORAGE_DRIVER. s3 and gcs are `BucketStorage`
 * (form uploads, multipart); every driver streams and pages (`objects`, `getStream`, `putStream`).
 */
export const storage: StreamingStorage = await drivers[env.STORAGE_DRIVER]();
