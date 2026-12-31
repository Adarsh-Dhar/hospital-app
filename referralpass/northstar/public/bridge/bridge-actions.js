// The actions Northstar shares with other agent sites, through its action bridge.
// bridge/agent-manifest.json (written by the build) loads this module in the bridge
// frame, which has no page and no staff key. Only public, read-only facts are shared:
// this hospital's public manifest. Transfer records stay behind the staff key and are
// never shared.

/**
 * Shares one read with the partner sites that call this site's network: the public
 * manifest (name, role, the fields a transfer request needs).
 */
class BridgeActions {
  /**
   * The sites allowed to call this read: Meridian, as an exact origin with the port.
   */
  static CALLERS = [
    "http://localhost:4002",
  ];

  /**
   * Register the shared read with the bridge's registry.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(BridgeActions.senderInfoAction());
  }

  /**
   * Describe the shared read of the public manifest.
   *
   * :return: The action definition.
   */
  static senderInfoAction() {
    return {
      // The page's own action has the same name and input, so the network's
      // instructions fit both.
      name: "get_sender_info",
      description: "Read this hospital's public agent manifest: its name and the fields a transfer request needs. Changes nothing. Call it when the visitor asks what this hospital is or what a request requires.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: BridgeActions.readSenderInfo,
    };
  }

  /**
   * Read the public agent manifest on this origin.
   *
   * :return: A promise of the public facts.
   */
  static async readSenderInfo() {
    const response = await fetch("/.well-known/agent.json");
    if (!response.ok) {
      throw new Error(`The public manifest answered ${response.status}.`);
    }
    const manifest = await response.json();
    const {publicKey, ...info} = manifest;
    return info;
  }
}

export const registerActions = BridgeActions.registerActions;
