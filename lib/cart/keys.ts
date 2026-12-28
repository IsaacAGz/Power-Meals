export const cartKey = (sessionId: string) => `cart:session:${sessionId}`;

/** Ids of the orders this browser placed as a guest, attached to the account when it signs in. */
export const guestOrdersKey = (sessionId: string) => `guest:orders:${sessionId}`;
