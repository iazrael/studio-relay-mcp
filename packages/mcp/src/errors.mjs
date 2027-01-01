const pauseCodes=new Set([
  'UNUSUAL_ACTIVITY','RATE_LIMITED','QUOTA_EXCEEDED','QUOTA_OR_RATE_LIMIT',
  'CREDITS_INSUFFICIENT','MODEL_ACCESS_DENIED','PROVIDER_RESTRICTED',
]);

export class ProviderError extends Error {
  constructor(code,message,options) {
    super(message,options);
    this.code=code;
  }
  get pauseProvider() { return pauseCodes.has(this.code); }
}

export const isSafeError=error=>(error?.constructor===Error || error instanceof ProviderError)
  && !error.message.includes('\n') && /[\u4e00-\u9fff]/.test(error.message);
