export function createHostContextQueue({ canApply, apply }) {
  let pendingHostContext;
  return {
    get roomId() { return pendingHostContext?.roomId; },
    receive(context) {
      pendingHostContext = context;
      return this.flush();
    },
    flush() {
      if (!pendingHostContext || !canApply()) return false;
      const context = pendingHostContext;
      pendingHostContext = undefined;
      apply(context);
      return true;
    },
  };
}
