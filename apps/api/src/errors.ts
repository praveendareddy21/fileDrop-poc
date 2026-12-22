import type { ApiErrorBody, ErrorCode } from '@filedrop/shared';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly existing?: ApiErrorBody['error']['existing'],
  ) {
    super(message);
  }

  toBody(): ApiErrorBody['error'] {
    return {
      code: this.code,
      message: this.message,
      ...(this.existing ? { existing: this.existing } : {}),
    };
  }
}
