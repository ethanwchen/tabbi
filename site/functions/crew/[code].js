// GET /crew/<code>: the Study Crews invite page for that code (see ../../_invite.mjs).

import { inviteResponse } from '../../_invite.mjs';

export function onRequestGet(context) {
  return inviteResponse('crew', context.request);
}

// Link checkers and previews ask with HEAD first, which Pages would answer with
// a 404 without this. The runtime drops the body.
export const onRequestHead = onRequestGet;
