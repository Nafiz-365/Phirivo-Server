import { EventEmitter } from "node:events";

const emitter = new EventEmitter();
emitter.setMaxListeners(0);

export function publishNotificationEvent(userId, event) {
    if (!userId) return;
    emitter.emit(String(userId), event);
}

export function subscribeNotificationEvents(userId, listener) {
    const channel = String(userId);
    emitter.on(channel, listener);
    return () => {
        emitter.off(channel, listener);
    };
}
