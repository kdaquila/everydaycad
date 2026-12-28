import { useServer } from "./store";

/** An address on the server, for the folder that this page works in. It can have others too. */
export function inFolder(address: string) {
  const { folder } = useServer.getState();
  if (!folder) return address;
  return `${address}${address.includes("?") ? "&" : "?"}folder=${folder}`;
}
