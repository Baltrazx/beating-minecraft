package beater.looks;

import com.google.gson.*;
import com.mojang.blaze3d.vertex.*;
import java.lang.reflect.*;
import java.nio.file.*;
import java.util.*;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.renderer.v1.Renderer;
import net.fabricmc.fabric.api.client.renderer.v1.mesh.*;
import net.fabricmc.fabric.api.client.renderer.v1.model.FabricBlockStateModel;
import net.fabricmc.fabric.api.client.renderer.v1.sprite.*;
import net.minecraft.client.Minecraft;
import net.minecraft.client.model.Model;
import net.minecraft.client.model.geom.ModelPart;
import net.minecraft.client.renderer.*;
import net.minecraft.client.renderer.block.BlockAndTintGetter;
import net.minecraft.client.renderer.block.dispatch.*;
import net.minecraft.client.renderer.blockentity.BlockEntityRenderer;
import net.minecraft.client.renderer.blockentity.state.BlockEntityRenderState;
import net.minecraft.client.renderer.entity.*;
import net.minecraft.client.renderer.entity.state.EntityRenderState;
import net.minecraft.client.renderer.item.ItemModelResolver;
import net.minecraft.client.renderer.item.ItemStackRenderState;
import net.minecraft.client.renderer.rendertype.RenderType;
import net.minecraft.client.renderer.state.level.CameraRenderState;
import net.minecraft.client.renderer.texture.*;
import net.minecraft.client.resources.model.cuboid.ItemTransform;
import net.minecraft.client.resources.model.geometry.BakedQuad;
import net.minecraft.core.*;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.data.registries.VanillaRegistries;
import net.minecraft.resources.Identifier;
import net.minecraft.util.RandomSource;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.*;
import net.minecraft.world.level.block.*;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.Vec3;

/**
 * Lets the game itself say how things of mods look. When everything is loaded it writes looks.json
 * and ends: for the blocks and items the faces the game would draw, whatever format or code
 * made them, for the mobs the boxes of their models. Knows no mod.
 */
public final class Looks implements ClientModInitializer {
  private static final Gson GSON = new Gson();
  private final Minecraft game = Minecraft.getInstance();
  private final JsonArray shapes = new JsonArray();
  private final Map<String, Integer> known = new HashMap<>();
  private final JsonObject failed = new JsonObject();
  private boolean done;

  @Override public void onInitializeClient() {
    ClientTickEvents.END_CLIENT_TICK.register(mc -> {
      if (done || mc.getOverlay() != null) return;
      done = true;
      int code = 0;
      try { write(); } catch (Throwable e) { e.printStackTrace(); code = 3; }
      System.err.println("LOOKS done");
      System.err.flush();
      Runtime.getRuntime().halt(code); // nothing here is worth an orderly end
    });
  }

  private void write() throws Exception {
    JsonObject out = new JsonObject();
    out.addProperty("format", 1);
    // without a world the game has not yet said what items are made of, and mods ask for that
    try { BuiltInRegistries.DATA_COMPONENT_INITIALIZERS.build(VanillaRegistries.createLookup()).forEach(p -> p.apply()); } catch (RuntimeException e) { fail("components", e); }
    JsonObject blocks = new JsonObject(), mobs = new JsonObject(), items = new JsonObject();
    for (Block block : BuiltInRegistries.BLOCK) {
      Identifier id = BuiltInRegistries.BLOCK.getKey(block);
      if (id.getNamespace().equals("minecraft")) continue;
      JsonObject one = block(block);
      if (one != null) blocks.add(id.toString(), one);
    }
    for (var e : renderers().entrySet()) {
      Identifier id = BuiltInRegistries.ENTITY_TYPE.getKey(e.getKey());
      if (id.getNamespace().equals("minecraft")) continue;
      try { mobs.add(id.toString(), mob(e.getValue())); } catch (Throwable x) { fail(id.toString(), x); }
    }
    for (Item item : BuiltInRegistries.ITEM) {
      Identifier id = BuiltInRegistries.ITEM.getKey(item);
      if (id.getNamespace().equals("minecraft")) continue;
      try {
        JsonObject one = item(new ItemStack(item));
        if (one != null) items.add(id.toString(), one);
      } catch (Throwable e) { fail(id + " (item)", e); }
    }
    out.add("blocks", blocks);
    out.add("mobs", mobs);
    out.add("items", items);
    out.add("shapes", shapes);
    out.add("failed", failed);
    Files.writeString(Path.of(System.getProperty("beater.out"), "looks.json"), GSON.toJson(out));
  }

  private void fail(String what, Throwable e) {
    while (e.getCause() != null) e = e.getCause();
    StackTraceElement[] at = e.getStackTrace();
    failed.addProperty(what, e + (at.length > 0 ? " at " + at[0] : ""));
  }

  // ---- blocks ----

  /** What the model files do not say: null if there is nothing of the kind. */
  private JsonObject block(Block block) {
    List<BlockState> states = block.getStateDefinition().getPossibleStates();
    String name = BuiltInRegistries.BLOCK.getKey(block).toString();
    JsonObject one = new JsonObject();
    try {
      if (states.stream().anyMatch(s -> !plain(game.getModelManager().getBlockStateModelSet().get(s)))) {
        JsonArray all = new JsonArray();
        for (BlockState state : states) all.add(shape(faces(state)));
        one.add("states", all);
      }
    } catch (Throwable e) { fail(name, e); }
    if (block instanceof EntityBlock with) {
      try {
        JsonArray all = new JsonArray();
        boolean any = false;
        for (BlockState state : states) {
          JsonArray extra;
          // some prepare things at the first time that need a world, and do without from then on
          try { extra = drawn(with, state); } catch (RuntimeException e) { extra = drawn(with, state); }
          any |= extra.size() > 0;
          all.add(shape(extra));
        }
        if (any) one.add("drawn", all);
      } catch (Throwable e) { fail(name + " (drawn)", e); }
    }
    return one.size() > 0 ? one : null;
  }

  /** Made of the game's own kinds of models only: those are in files that can be read. */
  private static boolean plain(BlockStateModel model) {
    if (!model.getClass().getName().startsWith("net.minecraft.")) return false;
    List<BlockStateModelPart> parts = new ArrayList<>();
    model.collectParts(RandomSource.create(1), parts);
    return parts.stream().allMatch(p -> p.getClass().getName().startsWith("net.minecraft."));
  }

  private int shape(JsonArray faces) {
    if (faces.isEmpty()) return -1;
    return known.computeIfAbsent(faces.toString(), k -> { shapes.add(faces); return shapes.size() - 1; });
  }

  private JsonArray faces(BlockState state) {
    JsonArray out = new JsonArray();
    SpriteFinder finder = ((FabricTextureAtlas) game.getTextureManager().getTexture(QuadAtlas.BLOCK.getTextureLocation())).spriteFinder();
    BlockAndTintGetter world = world(state);
    QuadEmitter emitter = Renderer.get().quadEmitter(q -> {
      TextureAtlasSprite sprite = finder.find(q);
      var tint = q.tintIndex() < 0 ? null : game.getBlockColors().getTintSource(state, q.tintIndex());
      Face face = new Face(name(sprite), q.cullFace(), tint != null ? tint.color(state) : q.color(0));
      for (int i = 0; i < 4; i++) face.corner(q.x(i), q.y(i), q.z(i), within(q.u(i), sprite.getU0(), sprite.getU1()), within(q.v(i), sprite.getV0(), sprite.getV1()));
      out.add(face.json());
    });
    ((FabricBlockStateModel) game.getModelManager().getBlockStateModelSet().get(state)).emitQuads(emitter, world, BlockPos.ZERO, state, RandomSource.create(42), side -> false);
    return out;
  }

  /** A world with this one block in it and nothing else. */
  private static BlockAndTintGetter world(BlockState state) {
    BlockEntity entity = entity(state);
    return (BlockAndTintGetter) Proxy.newProxyInstance(Looks.class.getClassLoader(), new Class<?>[] { BlockAndTintGetter.class }, (self, m, args) -> {
      if (args != null && args.length > 0 && args[0] instanceof BlockPos at && at.equals(BlockPos.ZERO)) {
        if (m.getName().equals("getBlockState")) return state;
        if (m.getName().equals("getFluidState")) return state.getFluidState();
        if (m.getName().equals("getBlockEntity") && args.length == 1) return entity;
      }
      if (m.isDefault()) return InvocationHandler.invokeDefault(self, m, args);
      return call(m, BlockAndTintGetter.EMPTY, args);
    });
  }

  private static BlockEntity entity(BlockState state) {
    try { return state.getBlock() instanceof EntityBlock with ? with.newBlockEntity(BlockPos.ZERO, state) : null; } catch (RuntimeException e) { return null; }
  }

  /** What a block entity's renderer adds, before anything is in it. */
  @SuppressWarnings({ "unchecked", "rawtypes" })
  private JsonArray drawn(EntityBlock block, BlockState state) throws Throwable {
    JsonArray out = new JsonArray();
    BlockEntity entity = entity(state);
    if (entity == null) return out;
    BlockEntityRenderer renderer = game.getBlockEntityRenderDispatcher().getRenderer(entity);
    if (renderer == null) return out;
    BlockEntityRenderState at = renderer.createRenderState();
    renderer.extractRenderState(entity, at, 0f, Vec3.ZERO, null);
    renderer.submit(at, new PoseStack(), collector(out), new CameraRenderState());
    return out;
  }

  // ---- items ----

  /** Null if the item is one model of the game's own kind: that is in files that can be read. */
  private JsonObject item(ItemStack stack) throws Throwable {
    ItemStackRenderState at = new ItemStackRenderState();
    JsonObject display = new JsonObject();
    for (ItemDisplayContext place : ItemDisplayContext.values()) {
      if (place == ItemDisplayContext.NONE) continue;
      ItemTransform t = layers(at, stack, place).isEmpty() ? null : (ItemTransform) get(layers(at, stack, place).getFirst(), "itemTransform");
      if (t == null || t.equals(ItemTransform.NO_TRANSFORM)) continue;
      JsonArray values = new JsonArray();
      for (var v : List.of(t.rotation(), t.translation().mul(16, new org.joml.Vector3f()), t.scale())) for (int i = 0; i < 3; i++) values.add(round(v.get(i)));
      display.add(place.getSerializedName(), values);
    }
    List<Object> layers = layers(at, stack, ItemDisplayContext.GUI);
    Object model = method(ItemModelResolver.class, "getItemModel", 1).invoke(game.getItemModelResolver(), stack.get(DataComponents.ITEM_MODEL));
    boolean special = false;
    for (Object layer : layers) special |= get(layer, "specialRenderer") != null;
    if (model.getClass().getName().startsWith("net.minecraft.") && !special && layers.size() < 2) return null;
    for (Object layer : layers) ((ItemStackRenderState.LayerRenderState) layer).setItemTransform(ItemTransform.NO_TRANSFORM);
    JsonArray faces = new JsonArray();
    PoseStack pose = new PoseStack();
    pose.translate(0.5f, 0.5f, 0.5f); // the game draws them around the middle
    at.submit(pose, collector(faces), 0, 0, 0);
    JsonObject o = new JsonObject();
    o.add("display", display);
    o.addProperty("shape", shape(faces));
    return o;
  }

  private List<Object> layers(ItemStackRenderState at, ItemStack stack, ItemDisplayContext place) throws ReflectiveOperationException {
    game.getItemModelResolver().updateForTopItem(at, stack, place, null, null, 0);
    return new ArrayList<>(Arrays.asList((Object[]) get(at, "layers")).subList(0, (int) get(at, "activeLayerCount")));
  }

  // ---- what is handed to the game to be drawn ----

  @SuppressWarnings("unchecked")
  private SubmitNodeCollector collector(JsonArray out) {
    SubmitNodeCollector[] self = new SubmitNodeCollector[1];
    self[0] = (SubmitNodeCollector) Proxy.newProxyInstance(Looks.class.getClassLoader(), new Class<?>[] { SubmitNodeCollector.class }, (proxy, m, args) -> {
      if (m.isDefault()) return InvocationHandler.invokeDefault(proxy, m, args);
      switch (m.getName()) {
        case "order": return proxy;
        case "submitModel": model((Model<?>) args[0], args[1], (PoseStack) args[2], (RenderType) args[3], (int) args[6], (TextureAtlasSprite) args[7], out); break;
        case "submitModelPart": {
          Pen pen = new Pen(texture((RenderType) args[2]), (TextureAtlasSprite) args[5], out);
          ((ModelPart) args[0]).render((PoseStack) args[1], pen.consumer, 0, 0, (int) args[8]);
          pen.end();
          break;
        }
        case "submitCustomGeometry": {
          Pen pen = new Pen(texture((RenderType) args[1]), null, out);
          ((SubmitNodeCollector.CustomGeometryRenderer) args[2]).render(((PoseStack) args[0]).last(), pen.consumer);
          pen.end();
          break;
        }
        case "submitBlockModel": {
          for (Object part : (List<?>) args[2]) for (Direction side : sides()) quads(((BlockStateModelPart) part).getQuads(side), (PoseStack) args[0], (int[]) args[3], out);
          break;
        }
        case "submitItem": quads((List<BakedQuad>) args[6], (PoseStack) args[0], (int[]) args[5], out); break;
        default: // texts, shadows and the like
      }
      return null;
    });
    return self[0];
  }

  @SuppressWarnings({ "unchecked", "rawtypes" })
  private void model(Model model, Object state, PoseStack pose, RenderType type, int color, TextureAtlasSprite sprite, JsonArray out) {
    model.setupAnim(state);
    Pen pen = new Pen(texture(type), sprite, out);
    model.renderToBuffer(pose, pen.consumer, 0, 0, color);
    pen.end();
  }

  private static List<Direction> sides() {
    List<Direction> all = new ArrayList<>(Arrays.asList(Direction.values()));
    all.add(null);
    return all;
  }

  private static void quads(List<BakedQuad> quads, PoseStack pose, int[] tints, JsonArray out) {
    for (BakedQuad q : quads) {
      TextureAtlasSprite sprite = q.materialInfo().sprite();
      int tint = q.materialInfo().tintIndex();
      Face face = new Face(name(sprite), null, tint >= 0 && tint < tints.length ? tints[tint] : -1);
      for (int i = 0; i < 4; i++) {
        var p = pose.last().pose().transformPosition(q.position(i), new org.joml.Vector3f());
        long uv = q.packedUV(i);
        face.corner(p.x, p.y, p.z, within(Float.intBitsToFloat((int) (uv >> 32)), sprite.getU0(), sprite.getU1()), within(Float.intBitsToFloat((int) uv), sprite.getV0(), sprite.getV1()));
      }
      out.add(face.json());
    }
  }

  /** Takes the corners a model writes and makes faces of them. */
  private static final class Pen {
    private final String texture;
    private final TextureAtlasSprite sprite;
    private final JsonArray out;
    private final List<float[]> corners = new ArrayList<>();
    private int color = -1;
    final VertexConsumer consumer = (VertexConsumer) Proxy.newProxyInstance(Looks.class.getClassLoader(), new Class<?>[] { VertexConsumer.class }, (self, m, args) -> {
      if (m.isDefault()) return InvocationHandler.invokeDefault(self, m, args);
      switch (m.getName()) {
        case "addVertex" -> { if (corners.size() == 4) end(); corners.add(new float[] { (float) args[0], (float) args[1], (float) args[2], 0, 0 }); }
        case "setUv" -> { corners.getLast()[3] = (float) args[0]; corners.getLast()[4] = (float) args[1]; }
        case "setColor" -> color = args.length == 1 ? (int) args[0] : (int) args[3] << 24 | (int) args[0] << 16 | (int) args[1] << 8 | (int) args[2];
        default -> { }
      }
      return self;
    });

    Pen(String texture, TextureAtlasSprite sprite, JsonArray out) { this.texture = sprite != null ? name(sprite) : texture; this.sprite = sprite; this.out = out; }

    void end() {
      if (corners.size() == 4 && texture != null) {
        Face face = new Face(texture, null, color);
        for (float[] c : corners) face.corner(c[0], c[1], c[2], c[3], c[4]);
        out.add(face.json());
      }
      corners.clear();
    }
  }

  /** Corners: x, y, z in blocks and the place on the texture, 0 to 1. */
  private record Face(String texture, Direction cull, int color, JsonArray corners) {
    Face(String texture, Direction cull, int color) { this(texture, cull, color, new JsonArray()); }
    void corner(float... values) { for (float v : values) corners.add(round(v)); }
    JsonObject json() {
      JsonObject o = new JsonObject();
      o.addProperty("t", texture);
      o.add("c", corners);
      if (cull != null) o.addProperty("cull", cull.getName());
      if ((color & 0xffffff) != 0xffffff) o.addProperty("color", color & 0xffffff);
      return o;
    }
  }

  private static Number round(float v) { return Float.isFinite(v) ? Math.round(v * 10000) / 10000.0 : 0; }
  private static float within(float v, float from, float to) { return (v - from) / (to - from); }
  private static String name(TextureAtlasSprite sprite) { return sprite.contents().name().toString(); }

  /** The picture a render type uses, named like a sprite: without the folder and the ending. */
  private static String texture(RenderType type) {
    try {
      Map<?, ?> textures = (Map<?, ?>) get(get(type, "state"), "textures");
      Object binding = textures.containsKey("Sampler0") ? textures.get("Sampler0") : textures.isEmpty() ? null : textures.values().iterator().next();
      if (binding == null) return null;
      for (Field f : binding.getClass().getDeclaredFields()) if (f.getType() == Identifier.class) {
        f.setAccessible(true);
        return picture((Identifier) f.get(binding));
      }
    } catch (ReflectiveOperationException e) { }
    return null;
  }
  private static String picture(Identifier id) { return id.toString().replaceFirst(":textures/", ":").replaceFirst("\\.png$", ""); }

  // ---- mobs ----

  @SuppressWarnings("unchecked")
  private Map<EntityType<?>, EntityRenderer<?, ?>> renderers() throws ReflectiveOperationException {
    return (Map<EntityType<?>, EntityRenderer<?, ?>>) get(game.getEntityRenderDispatcher(), "renderers");
  }

  @SuppressWarnings({ "unchecked", "rawtypes" })
  private JsonObject mob(EntityRenderer renderer) throws Throwable {
    JsonObject o = new JsonObject();
    if (renderer instanceof ThrownItemRenderer) { o.addProperty("draw", "item"); return o; }
    EntityRenderState state = renderer.createRenderState();
    if (renderer instanceof LivingEntityRenderer living) {
      Model model = living.getModel();
      try { model.setupAnim(state); } catch (RuntimeException e) { model.resetPose(); } // some need a real mob
      PoseStack pose = new PoseStack();
      try { method(renderer.getClass(), "scale", 2).invoke(renderer, state, pose); } catch (ReflectiveOperationException e) { }
      try { o.addProperty("texture", picture(living.getTextureLocation((net.minecraft.client.renderer.entity.state.LivingEntityRenderState) state))); } catch (RuntimeException e) { } // depends on the mob's kind
      o.addProperty("scale", round(pose.last().pose().m00()));
      o.add("root", part(model.root()));
      return o;
    }
    // others keep their model in a field; whoever has none and draws nothing is only a helper
    for (Class<?> c = renderer.getClass(); c != EntityRenderer.class; c = c.getSuperclass()) for (Field f : c.getDeclaredFields()) {
      f.setAccessible(true);
      if (!Model.class.isAssignableFrom(f.getType()) || !(f.get(renderer) instanceof Model model)) continue;
      o.addProperty("scale", 1);
      o.add("root", part(model.root()));
      return o;
    }
    JsonArray faces = new JsonArray();
    renderer.submit(state, new PoseStack(), collector(faces), new CameraRenderState());
    if (!faces.isEmpty()) throw new IllegalStateException("drawn in a way that is not written down here");
    o.addProperty("draw", "nothing");
    return o;
  }

  private static JsonObject part(ModelPart part) throws ReflectiveOperationException {
    JsonObject o = new JsonObject();
    JsonArray at = new JsonArray();
    for (float v : new float[] { part.x, part.y, part.z, part.xRot, part.yRot, part.zRot }) at.add(round(v));
    o.add("at", at);
    JsonArray cubes = new JsonArray();
    // also what is not drawn just now, as the shields of a mob that has lost them
    for (Object cube : (List<?>) get(part, "cubes")) {
      JsonArray sides = new JsonArray();
      for (ModelPart.Polygon p : ((ModelPart.Cube) cube).polygons) {
        JsonObject side = new JsonObject();
        JsonArray n = new JsonArray(), v = new JsonArray();
        for (float f : new float[] { p.normal().x(), p.normal().y(), p.normal().z() }) n.add(round(f));
        for (ModelPart.Vertex c : p.vertices()) {
          JsonArray one = new JsonArray();
          for (float f : new float[] { c.x(), c.y(), c.z() }) one.add(round(f));
          one.add((double) c.u()); one.add((double) c.v());
          v.add(one);
        }
        side.add("n", n); side.add("v", v);
        sides.add(side);
      }
      cubes.add(sides);
    }
    o.add("cubes", cubes);
    JsonObject parts = new JsonObject();
    for (var child : ((Map<?, ?>) get(part, "children")).entrySet()) parts.add(child.getKey().toString(), part((ModelPart) child.getValue()));
    o.add("parts", parts);
    if (!part.visible) o.addProperty("hidden", true); // while nothing is known about the mob
    return o;
  }

  // ---- reflection ----

  private static Object get(Object of, String name) throws ReflectiveOperationException {
    for (Class<?> c = of.getClass(); c != null; c = c.getSuperclass()) {
      try { Field f = c.getDeclaredField(name); f.setAccessible(true); return f.get(of); } catch (NoSuchFieldException e) { }
    }
    throw new NoSuchFieldException(name);
  }
  private static Method method(Class<?> of, String name, int count) throws NoSuchMethodException {
    for (Class<?> c = of; c != null; c = c.getSuperclass()) for (Method m : c.getDeclaredMethods()) {
      if (m.getName().equals(name) && m.getParameterCount() == count) { m.setAccessible(true); return m; }
    }
    throw new NoSuchMethodException(name);
  }
  private static Object call(Method m, Object on, Object[] args) throws Throwable {
    try { return m.invoke(on, args); } catch (InvocationTargetException e) { throw e.getCause(); }
  }
}
