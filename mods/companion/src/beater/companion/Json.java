package beater.companion;

import com.google.gson.*;
import java.lang.reflect.*;
import java.util.*;
import net.minecraft.core.*;
import net.minecraft.core.component.DataComponentMap;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.*;
import net.minecraft.world.item.*;

/** Turns whatever a mod keeps in its menu into JSON, by looking at the fields. Knows no mod. */
final class Json {
  private static final int DEPTH = 6;
  private static final int LIST = 200;

  static JsonElement of(Object value) { return of(value, DEPTH, Collections.newSetFromMap(new IdentityHashMap<>())); }

  private static JsonElement of(Object v, int depth, Set<Object> path) {
    if (v == null) return JsonNull.INSTANCE;
    if (v instanceof Boolean b) return new JsonPrimitive(b);
    if (v instanceof Double d && !Double.isFinite(d) || v instanceof Float f && !Float.isFinite(f)) return JsonNull.INSTANCE;
    if (v instanceof Number n) return new JsonPrimitive(n);
    if (v instanceof String || v instanceof Character || v instanceof UUID || v instanceof Identifier) return new JsonPrimitive(v.toString());
    if (v instanceof Enum<?> e) return new JsonPrimitive(e.name());
    if (v instanceof Component c) return new JsonPrimitive(c.getString());
    if (v instanceof ResourceKey<?> k) return new JsonPrimitive(k.identifier().toString());
    if (v instanceof Vec3i p) return list(List.of(p.getX(), p.getY(), p.getZ()), depth, path);
    if (v instanceof ItemStack s) return stack(s, null);
    if (v instanceof Item i) return new JsonPrimitive(BuiltInRegistries.ITEM.getKey(i).toString());
    if (depth == 0 || skipped(v)) return JsonNull.INSTANCE;
    if (!path.add(v)) return JsonNull.INSTANCE; // a circle
    try {
      if (v instanceof Optional<?> o) return of(o.orElse(null), depth, path);
      if (v instanceof com.mojang.datafixers.util.Either<?, ?> e) {
        JsonObject o = new JsonObject();
        e.ifLeft(x -> o.add("left", of(x, depth - 1, path)));
        e.ifRight(x -> o.add("right", of(x, depth - 1, path)));
        return o;
      }
      if (v instanceof Collection<?> c) return list(c, depth - 1, path);
      if (v instanceof int[] a) return list(Arrays.stream(a).boxed().toList(), depth - 1, path);
      if (v instanceof Object[] a) return list(Arrays.asList(a), depth - 1, path);
      if (v instanceof Map<?, ?> m) {
        JsonObject o = new JsonObject();
        int n = 0;
        for (Map.Entry<?, ?> e : m.entrySet()) {
          if (n++ >= LIST) break;
          JsonElement key = of(e.getKey(), 1, path);
          o.add(key.isJsonPrimitive() ? key.getAsString() : String.valueOf(n), of(e.getValue(), depth - 1, path));
        }
        return o;
      }
      return fields(v, Object.class, depth - 1, path);
    } finally {
      path.remove(v);
    }
  }

  private static JsonArray list(Collection<?> c, int depth, Set<Object> path) {
    JsonArray a = new JsonArray();
    for (Object x : c) {
      if (a.size() >= LIST) break;
      a.add(of(x, depth, path));
    }
    return a;
  }

  /** The fields a mod's own classes add on top of the game's class `until`. */
  static JsonObject fields(Object v, Class<?> until) {
    return fields(v, until, DEPTH, Collections.newSetFromMap(new IdentityHashMap<>()));
  }

  private static JsonObject fields(Object v, Class<?> until, int depth, Set<Object> path) {
    JsonObject o = new JsonObject();
    for (Class<?> c = v.getClass(); c != null && c != until; c = c.getSuperclass()) {
      for (Field f : c.getDeclaredFields()) {
        if (Modifier.isStatic(f.getModifiers()) || f.isSynthetic() || o.has(f.getName())) continue;
        try {
          f.setAccessible(true);
          JsonElement e = of(f.get(v), depth, path);
          if (!e.isJsonNull()) o.add(f.getName(), e);
        } catch (Throwable ignored) { } // closed to reflection: not shown
      }
    }
    return o;
  }

  // the world and what hangs on it: endless, and nothing for a window; functions have nothing to show
  private static boolean skipped(Object v) {
    String name = v.getClass().getName();
    return v instanceof net.minecraft.world.level.Level || v instanceof net.minecraft.world.entity.Entity
      || v instanceof net.minecraft.world.level.block.entity.BlockEntity || v instanceof net.minecraft.server.MinecraftServer
      || v instanceof net.minecraft.world.Container || v instanceof net.minecraft.world.inventory.Slot
      || v instanceof net.minecraft.world.inventory.ContainerLevelAccess || v instanceof Registry<?> || v instanceof HolderLookup.Provider
      || v instanceof DataComponentMap || name.contains("$$Lambda") || name.startsWith("java.lang.") || name.startsWith("java.util.concurrent")
      || name.startsWith("org.slf4j");
  }

  static JsonObject stack(ItemStack s, net.minecraft.server.level.ServerPlayer player) {
    JsonObject o = new JsonObject();
    if (s.isEmpty()) return o;
    o.addProperty("item", BuiltInRegistries.ITEM.getKey(s.getItem()).toString());
    o.addProperty("count", s.getCount());
    o.addProperty("label", s.getHoverName().getString());
    if (player != null) {
      try {
        JsonArray lines = new JsonArray();
        List<Component> tooltip = s.getTooltipLines(Item.TooltipContext.of(player.level()), player, TooltipFlag.NORMAL);
        for (int i = 1; i < tooltip.size() && i < 12; i++) if (!tooltip.get(i).getString().isBlank()) lines.add(tooltip.get(i).getString());
        if (lines.size() > 0) o.add("tooltip", lines);
      } catch (Throwable ignored) { } // some tooltips need a client
    }
    return o;
  }
}
