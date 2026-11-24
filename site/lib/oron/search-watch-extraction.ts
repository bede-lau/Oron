import type { ModelStageReceipt } from './web-research';

export type SearchWatchClaim = {
  sourceUrl: string;
  title: string;
  summary: string;
  publishedAt: string | null;
  publishedAtExcerpt: string | null;
  updatedAt: string | null;
  updatedAtExcerpt: string | null;
  eventDate: string | null;
  eventDateExcerpt: string | null;
  location: string | null;
  locationExcerpt: string | null;
  priceAmount: number | null;
  priceCurrency: 'GBP'|'USD'|'EUR'|'unknown';
  priceUnit?: 'one_time'|'hour'|'day'|'week'|'month'|'year'|'unknown';
  priceExcerpt: string | null;
  availability: 'available'|'unavailable'|'unknown';
  availabilityExcerpt: string | null;
  variant: string | null;
  variantExcerpt: string | null;
  conflictingFacts: boolean;
};
export type SearchWatchExtraction = { claims: SearchWatchClaim[]; receipt?: ModelStageReceipt; limitation?: string };
