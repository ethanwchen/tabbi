// GET /download: the header's Download link. Sends Windows visitors the
// Windows installer and everyone else the Mac download (see ../_download.mjs).

import { downloadResponse } from '../_download.mjs';

export function onRequestGet(context) {
  return downloadResponse(context.request);
}

// Link checkers and previews ask with HEAD first, which Pages would answer with
// a 404 without this. The runtime drops the body.
export const onRequestHead = onRequestGet;
