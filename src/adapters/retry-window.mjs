// Bound a continuous native retry episode without capping healthy model or tool work.
export const retryTimeoutMessage = '服务重连超时。本轮已结束，可以重试。';

export function retryWindow(emit, onTimeout, ms = 120_000) {
  let timer;
  return {
    start() {
      if (timer) return;
      emit({type:'connection-retry', active:true});
      timer = setTimeout(onTimeout, ms);
      timer.unref?.();
    },
    clear() {
      if (!timer) return;
      clearTimeout(timer);
      timer = undefined;
      emit({type:'connection-retry', active:false});
    }
  };
}
