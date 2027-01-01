// Meridian receiving workflow. Rules live in @referralpass/protocol/receiver.
import { agent, PEERS, SERVICES, BEDS } from "./agent";
import { createReceiver } from "@referralpass/protocol/receiver";

export const { capacity, getTransfer, handleA2A, receiverView, setCapacity, decide } = createReceiver(agent, {
  beds: BEDS,
  services: () => SERVICES,
  peers: () => PEERS,
  validMs: Number(process.env.ACCEPT_MS || 30 * 60e3),
});
