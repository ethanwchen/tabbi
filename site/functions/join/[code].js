// GET /join/<code>: the Party invite page for that code (see ../../_invite.mjs).

import { inviteResponse } from '../../_invite.mjs';

export function onRequestGet(context) {
  return inviteResponse('join', context.request);
}

// Link checkers and previews ask with HEAD first, which Pages would answer with
// a 404 without this. The runtime drops the body.
export const onRequestHead = onRequestGet;
