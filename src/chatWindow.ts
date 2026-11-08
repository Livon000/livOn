/**
 * Messages fetched and persisted per conversation. The cache and the network
 * query must use the same window; otherwise opening a chat can show sixty
 * cached rows and then abruptly replace them with fifty server rows.
 */
export const MESSAGE_PAGE_SIZE = 60;
