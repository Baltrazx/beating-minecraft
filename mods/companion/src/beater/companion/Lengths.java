package beater.companion;

import io.netty.buffer.*;
import io.netty.channel.*;
import java.lang.reflect.Field;
import net.minecraft.core.component.DataComponentType;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.*;
import net.minecraft.network.codec.StreamCodec;
import net.minecraft.network.protocol.game.*;

/**
 * Items carry data of mods in a form only that mod can read, without saying how long it is: one
 * such item and the rest of the packet is lost on the bot. For connections of bots, and only for
 * those, the length is written in front, so it can be skipped. Players with the mods see nothing
 * of this.
 */
final class Lengths {
  private static final ThreadLocal<Boolean> BOT = ThreadLocal.withInitial(() -> false);

  /** Once, after all mods have registered their types. */
  static void install() throws ReflectiveOperationException {
    for (DataComponentType<?> type : BuiltInRegistries.DATA_COMPONENT_TYPE) {
      if (Dump.modded(BuiltInRegistries.DATA_COMPONENT_TYPE.getKey(type))) wrap(type);
    }
  }

  private static <T> void wrap(DataComponentType<T> type) throws ReflectiveOperationException {
    for (Field field : type.getClass().getDeclaredFields()) {
      if (!StreamCodec.class.isAssignableFrom(field.getType())) continue;
      field.setAccessible(true);
      @SuppressWarnings("unchecked")
      StreamCodec<RegistryFriendlyByteBuf, T> plain = (StreamCodec<RegistryFriendlyByteBuf, T>) field.get(type);
      field.set(type, StreamCodec.<RegistryFriendlyByteBuf, T>of((buf, value) -> {
        if (!BOT.get()) { plain.encode(buf, value); return; }
        ByteBuf own = Unpooled.buffer();
        try {
          plain.encode(new RegistryFriendlyByteBuf(own, buf.registryAccess()), value);
          buf.writeVarInt(own.readableBytes());
          buf.writeBytes(own);
        } finally { own.release(); }
      }, plain::decode));
    }
  }

  /** Packets a bot has no use for and that hold things of mods it could not read past. */
  private static boolean unreadable(Object msg) {
    return msg instanceof ClientboundRecipeBookAddPacket
      || msg instanceof ClientboundLevelParticlesPacket p && Dump.modded(BuiltInRegistries.PARTICLE_TYPE.getKey(p.getParticle().getType()));
  }

  /** From now on packets to this connection have the lengths. */
  static void use(Channel channel) {
    channel.eventLoop().execute(() -> {
      if (channel.pipeline().get("beater") != null || !channel.isOpen()) return;
      channel.pipeline().addBefore(HandlerNames.PACKET_HANDLER, "beater", new ChannelOutboundHandlerAdapter() {
        // the packet is turned into bytes within this call, on this thread
        @Override public void write(ChannelHandlerContext ctx, Object msg, ChannelPromise promise) throws Exception {
          if (unreadable(msg)) { promise.setSuccess(); return; }
          BOT.set(true);
          try { ctx.write(msg, promise); } finally { BOT.set(false); }
        }
      });
    });
  }
}
