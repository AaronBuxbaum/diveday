/**
 * The offline roll-call protocol every offline-manifest route speaks: a cached page from an
 * earlier deploy that sends another value is told to reload (`426 offline_update_required`)
 * rather than read or write with rules it does not know. Separate from authorization and the
 * encrypted record format. Bump the value when the device and server must change together.
 */
export const ROLL_CALL_PROTOCOL_HEADER = "x-diveday-roll-call-protocol";
export const ROLL_CALL_PROTOCOL = "3";

export const ROLL_CALL_PROTOCOL_HEADERS = { [ROLL_CALL_PROTOCOL_HEADER]: ROLL_CALL_PROTOCOL };

export function speaksRollCallProtocol(request: Pick<Request, "headers"> | undefined): boolean {
  return request?.headers.get(ROLL_CALL_PROTOCOL_HEADER) === ROLL_CALL_PROTOCOL;
}
