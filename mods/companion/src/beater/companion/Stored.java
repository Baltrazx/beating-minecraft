package beater.companion;

import com.google.gson.*;
import java.lang.reflect.*;
import java.util.*;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.item.*;

/**
 * What a storage terminal shows. Its items are in no slots: the mod sends them to its own client in
 * its own way. On the server they are somewhere behind the menu, as a list of things that hold an
 * item and a long, the amount. This looks for the largest such list. Knows no mod.
 */
final class Stored {
  private static final int OBJECTS = 4000, DEPTH = 14, LIST = 200;

  record Entry(Item item, long count, String label) {}

  static JsonArray of(AbstractContainerMenu menu) {
    List<Entry> best = List.of();
    Set<Object> seen = Collections.newSetFromMap(new IdentityHashMap<>());
    Deque<Object[]> todo = new ArrayDeque<>();
    todo.add(new Object[] { menu, 0 });
    while (!todo.isEmpty() && seen.size() < OBJECTS) {
      Object[] next = todo.poll();
      Object v = next[0];
      int depth = (int) next[1];
      if (v == null || !seen.add(v)) continue;
      Collection<?> inside = v instanceof Map<?, ?> m ? m.values() : v instanceof Collection<?> c ? c : v instanceof Object[] a ? Arrays.asList(a) : v instanceof Optional<?> o ? o.stream().toList() : null;
      if (inside != null) {
        List<Entry> found = v instanceof Map<?, ?> m && !m.isEmpty() && m.values().iterator().next() instanceof Long ? pairs(m) : entries(inside);
        if (found.size() > best.size()) best = found;
        if (!found.isEmpty() || depth >= DEPTH) continue;
        int n = 0;
        for (Object x : inside) { if (n++ > 64) break; if (walked(x)) todo.add(new Object[] { x, depth + 1 }); }
        if (v instanceof Map<?, ?> m) { n = 0; for (Object x : m.keySet()) { if (n++ > 64) break; if (walked(x)) todo.add(new Object[] { x, depth + 1 }); } }
      } else if (depth < DEPTH) {
        for (Object x : fields(v)) if (walked(x)) todo.add(new Object[] { x, depth + 1 });
      }
    }
    JsonArray out = new JsonArray();
    best.stream().sorted(Comparator.comparingLong(Entry::count).reversed()).limit(LIST).forEach(e -> {
      JsonObject o = new JsonObject();
      o.addProperty("item", BuiltInRegistries.ITEM.getKey(e.item).toString());
      o.addProperty("count", e.count);
      o.addProperty("label", e.label);
      out.add(o);
    });
    return out;
  }

  // only things of mods and what holds things: behind the game's own classes is the whole world
  private static boolean walked(Object v) {
    if (v == null || v instanceof Enum<?> || v instanceof Class<?>) return false;
    if (v instanceof Map<?, ?> || v instanceof Collection<?> || v instanceof Object[] || v instanceof Optional<?>) return true;
    return ofMod(v.getClass()) && !v.getClass().isHidden();
  }

  private static boolean ofMod(Class<?> c) {
    String n = c.getName();
    return !c.isPrimitive() && !n.matches("(java|javax|jdk|sun|net\\.minecraft|com\\.mojang|com\\.google|io\\.netty|it\\.unimi|org\\.(slf4j|apache|joml|spongepowered)|net\\.fabricmc|kotlin|beater)\\..*");
  }

  // the values of the fields a mod's classes declare
  private static List<Object> fields(Object v) {
    List<Object> out = new ArrayList<>();
    for (Class<?> c = v.getClass(); c != null; c = c.getSuperclass()) {
      if (!ofMod(c)) continue;
      for (Field f : c.getDeclaredFields()) {
        if (Modifier.isStatic(f.getModifiers())) continue;
        try { f.setAccessible(true); out.add(f.get(v)); } catch (Throwable ignored) { }
      }
    }
    return out;
  }

  private static List<Entry> entries(Collection<?> all) {
    List<Entry> out = new ArrayList<>();
    for (Object x : all) {
      if (x == null || !ofMod(x.getClass())) return List.of();
      List<Object> fields = fields(x);
      Long count = null;
      for (Object f : fields) if (f instanceof Long n) { count = n; break; }
      if (count == null) return List.of();
      Entry e = entry(fields, count);
      // fluids and the like stand between the items
      if (e == null) { if (out.isEmpty() && all.size() == 1) return List.of(); continue; }
      if (count > 0) out.add(e);
    }
    return out;
  }

  private static List<Entry> pairs(Map<?, ?> all) {
    List<Entry> out = new ArrayList<>();
    for (Map.Entry<?, ?> x : all.entrySet()) {
      Entry e = x.getValue() instanceof Long n ? entry(Collections.singletonList(x.getKey()), n) : null;
      if (e != null && e.count > 0) out.add(e);
    }
    return out;
  }

  private static Entry entry(List<Object> fields, long count) {
    for (Object f : fields) { Entry e = item(f, count); if (e != null) return e; }
    // "a resource" that in turn has the item
    for (Object f : fields) if (f != null && ofMod(f.getClass())) for (Object g : fields(f)) { Entry e = item(g, count); if (e != null) return e; }
    return null;
  }

  private static Entry item(Object v, long count) {
    if (v instanceof ItemStack s && !s.isEmpty()) return new Entry(s.getItem(), count, s.getHoverName().getString());
    if (v instanceof Item i && i != Items.AIR) return new Entry(i, count, new ItemStack(i).getHoverName().getString());
    return null;
  }
}
