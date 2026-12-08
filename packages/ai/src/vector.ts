import { EmbeddingDimensionError } from "./errors.ts";

/**
 * Cosine similarity of two vectors; 0 when either is a zero vector. Vectors of different lengths
 * come from different models or settings and are not comparable: EmbeddingDimensionError.
 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
	if (a.length !== b.length) throw new EmbeddingDimensionError(a.length, b.length);
	let dot = 0;
	let na = 0;
	let nb = 0;
	for (let i = 0; i < a.length; i++) {
		const x = a[i] as number;
		const y = b[i] as number;
		dot += x * y;
		na += x * x;
		nb += y * y;
	}
	const denom = Math.sqrt(na) * Math.sqrt(nb);
	return denom === 0 ? 0 : dot / denom;
}
