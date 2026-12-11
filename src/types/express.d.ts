declare global {
  namespace Express {
    interface Request {
      user?: { id: string; email: string; kycStatus: string };
      sessionId?: string;
      rawBody?: Buffer;
    }
  }
}
export {};
