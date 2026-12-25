// GET /appstore: the short link to Tabbi's Mac App Store page, for sharing
// and for print (see ../_download.mjs).

import { appStoreResponse } from '../_download.mjs';

export function onRequestGet() {
  return appStoreResponse();
}

// Link checkers and previews ask with HEAD first, which Pages would answer with
// a 404 without this. The runtime drops the body.
export const onRequestHead = onRequestGet;
