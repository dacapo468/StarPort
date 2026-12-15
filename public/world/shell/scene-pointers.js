export function createScenePointers(canvas) {
  const owners = new Map();
  const release = id => {
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  };
  return {
    capture(event, scope) {
      if (!scope?.live) return;
      canvas.setPointerCapture(event.pointerId);
      owners.set(event.pointerId, scope.token);
    },
    owns(event, scope) {
      return !!scope && owners.get(event.pointerId) === scope.token;
    },
    canMove(event, scope) {
      if (!scope) return false;
      const owner = owners.get(event.pointerId);
      if (owner !== undefined) return owner === scope.token;
      return event.buttons === 0 && (event.pointerType === 'mouse' || event.pointerType === 'pen');
    },
    finish(event, scope) {
      if (!this.owns(event, scope)) return false;
      const id = event.pointerId;
      if (event.type === 'lostpointercapture' && canvas.hasPointerCapture(id)) return false;
      owners.delete(id);
      release(id);
      return true;
    },
    cancel(scope) {
      for (const [id, token] of owners) {
        if (scope.token !== token) continue;
        owners.delete(id);
        release(id);
      }
    },
  };
}
