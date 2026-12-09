/**
 * @quatrain/okf - foundation errors
 * @license AGPL-3.0-only
 */

/** Raised when a bundle or a caller requests an OKF version that is not registered. */
export class OkfUnsupportedVersionError extends Error {
   constructor(
      public readonly version: string | undefined,
      public readonly supported: string[]
   ) {
      super(
         version === undefined
            ? `No OKF version module is registered`
            : `Unsupported OKF version '${version}' (supported: ${
                 supported.length ? supported.join(', ') : 'none'
              }); upgrade the OKF packages or register the module`
      )
      this.name = 'OkfUnsupportedVersionError'
   }
}

/** Raised when a path resolves outside the bundle root. */
export class OkfPathEscapeError extends Error {
   constructor(public readonly path: string) {
      super(`Path '${path}' resolves outside the bundle root`)
      this.name = 'OkfPathEscapeError'
   }
}
