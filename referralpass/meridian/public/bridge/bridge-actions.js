// The actions Meridian shares with other agent sites, through its action bridge.
// bridge/agent-manifest.json (written by the build) loads this module in the bridge
// frame, which has no page and no staff key. Only public, read-only facts are shared:
// this hospital's service directory from its agent manifest. Transfer records,
// capacity and clinician decisions stay behind the staff key and are never shared.

/**
 * Shares one read with the partner sites that call this site's network: the public
 * service directory (name, services, bed types, required request details).
 */
class BridgeActions {
  /**
   * The sites allowed to call this read: Northstar, as an exact origin with the port.
   * The directory shows only public facts, but "*" would share it with every site.
   */
  static CALLERS = [
    "http://127.0.0.1:4001",
  ];

  /**
   * Register the shared read with the bridge's registry.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(BridgeActions.receiverInfoAction());
  }

  /**
   * Describe the shared read of the service directory.
   *
   * :return: The action definition.
   */
  static receiverInfoAction() {
    return {
      // The page's own action has the same name and input, so the network's
      // instructions fit both.
      name: "get_receiver_info",
      description: "Read this hospital's public service directory: the name, the services it accepts, the bed types and the details a transfer request must include. Changes nothing. Call it when the visitor asks what this hospital offers or what a request needs.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: BridgeActions.readReceiverInfo,
    };
  }

  /**
   * Read the public agent manifest on this origin. It holds no secrets: the signing
   * public key is public by design, and no staff data is in it.
   *
   * :return: A promise of the directory facts.
   */
  static async readReceiverInfo() {
    const response = await fetch("/.well-known/agent.json");
    if (!response.ok) {
      throw new Error(`The service directory answered ${response.status}.`);
    }
    const manifest = await response.json();
    const {publicKey, ...directory} = manifest;
    return directory;
  }
}

export const registerActions = BridgeActions.registerActions;
