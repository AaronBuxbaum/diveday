type PublicHandler = (...args: never[]) => Response | Promise<Response>;

export type PublicRouteSpec<Handler extends PublicHandler> = {
  readonly openBecause: string;
  readonly run: Handler;
};

export function publicRoute<Handler extends PublicHandler>(
  spec: PublicRouteSpec<Handler>,
): Handler {
  return spec.run;
}
