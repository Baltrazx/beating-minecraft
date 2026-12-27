package beater.companion;

import io.netty.channel.Channel;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.event.lifecycle.v1.*;
import net.fabricmc.fabric.api.networking.v1.*;
import net.minecraft.network.Connection;
import net.minecraft.network.RegistryFriendlyByteBuf;
import net.minecraft.network.codec.StreamCodec;
import net.minecraft.network.protocol.common.custom.CustomPacketPayload;
import net.minecraft.resources.Identifier;
import net.minecraft.server.network.ServerCommonPacketListenerImpl;

/** The only file that knows Fabric. Another loader needs its own copy of these few lines. */
public final class FabricEntry implements ModInitializer {
  record Window(byte[] json) implements CustomPacketPayload {
    static final Type<Window> TYPE = new Type<>(Identifier.fromNamespaceAndPath("beater", "window"));
    static final StreamCodec<RegistryFriendlyByteBuf, Window> CODEC = StreamCodec.of(
      (buf, w) -> buf.writeBytes(w.json),
      buf -> { byte[] b = new byte[buf.readableBytes()]; buf.readBytes(b); return new Window(b); });
    @Override public Type<Window> type() { return TYPE; }
  }

  /** Sent by a bot while it connects: it reads windows and items the way this mod writes them. */
  record Hello() implements CustomPacketPayload {
    static final Type<Hello> TYPE = new Type<>(Identifier.fromNamespaceAndPath("beater", "hello"));
    @Override public Type<Hello> type() { return TYPE; }
  }

  @Override public void onInitialize() {
    PayloadTypeRegistry.serverboundConfiguration().register(Hello.TYPE, StreamCodec.unit(new Hello()));
    ServerConfigurationNetworking.registerGlobalReceiver(Hello.TYPE, (hello, context) -> {
      try { Lengths.use(channelOf(context.packetListener())); } catch (ReflectiveOperationException e) { throw new RuntimeException(e); }
    });
    PayloadTypeRegistry.clientboundPlay().register(Window.TYPE, Window.CODEC);
    Windows windows = new Windows();
    ServerLifecycleEvents.SERVER_STARTING.register(server -> {
      try { Lengths.install(); } catch (ReflectiveOperationException e) { throw new RuntimeException(e); }
    });
    ServerLifecycleEvents.SERVER_STARTED.register(server -> {
      try { Dump.write(server, channels()); } catch (Exception e) { throw new RuntimeException("could not write " + Dump.FILE, e); }
    });
    ServerTickEvents.END_SERVER_TICK.register(server -> {
      for (var player : server.getPlayerList().getPlayers()) {
        if (!ServerPlayNetworking.canSend(player, Window.TYPE)) continue;
        try {
          windows.look(player, server.getTickCount(), (to, json) -> ServerPlayNetworking.send(to, new Window(json)));
        } catch (Throwable e) { windows.forget(player.getUUID()); } // never take the server down for a picture
      }
    });
    ServerPlayConnectionEvents.DISCONNECT.register((handler, server) -> windows.forget(handler.player.getUUID()));
  }

  /** A mod may turn away who does not know its channels. Fabric's own are left out: some wait for an answer. */
  private static java.util.List<String> channels() {
    java.util.List<String> all = new java.util.ArrayList<>();
    try {
      Object registry = PayloadTypeRegistry.clientboundConfiguration();
      var field = registry.getClass().getDeclaredField("packetTypes");
      field.setAccessible(true);
      for (Object id : ((java.util.Map<?, ?>) field.get(registry)).keySet()) {
        String space = ((Identifier) id).getNamespace();
        if (!space.startsWith("fabric") && !space.equals("minecraft") && !space.equals("c")) all.add(id.toString());
      }
    } catch (ReflectiveOperationException | RuntimeException e) { } // another version of Fabric's API: none
    return all;
  }

  private static Channel channelOf(ServerCommonPacketListenerImpl listener) throws ReflectiveOperationException {
    var connection = ServerCommonPacketListenerImpl.class.getDeclaredField("connection");
    connection.setAccessible(true);
    var channel = Connection.class.getDeclaredField("channel");
    channel.setAccessible(true);
    return (Channel) channel.get(connection.get(listener));
  }
}
