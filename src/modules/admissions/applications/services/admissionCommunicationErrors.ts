export class AdmissionCommunicationsError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
