/// <reference types="vite/client" />
declare module '../core/conversation-records.mjs' {
  export const interruptSentences: {
    unsent: string;
    approvedNotSent: string;
    sentNoReceipt: string;
    revoked: string;
  };
}
