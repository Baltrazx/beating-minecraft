import java.lang.classfile.*;
import java.lang.classfile.constantpool.*;
import java.lang.classfile.instruction.*;
import java.lang.reflect.AccessFlag;
import java.nio.file.*;
import java.util.*;
import java.util.jar.*;

// What the code of the windows of mods mentions, for mods/refine. Only reads the classes.
//   java Menus.java <file for the answer> <jar of a mod>...
public class Menus {
  static final Map<String, ClassModel> classes = new HashMap<>();

  public static void main(String[] args) throws Exception {
    Path nested = Files.createTempDirectory("jars");
    for (int i = 1; i < args.length; i++) read(Path.of(args[i]), nested);
    Files.writeString(Path.of(args[0]), menus());
  }

  static void read(Path jar, Path nested) throws Exception {
    try (JarFile file = new JarFile(jar.toFile())) {
      for (JarEntry e : Collections.list(file.entries())) {
        if (e.getName().endsWith(".jar")) {
          Path copy = Files.createTempFile(nested, "j", ".jar");
          try (var in = file.getInputStream(e)) { Files.copy(in, copy, StandardCopyOption.REPLACE_EXISTING); }
          read(copy, nested);
        } else if (e.getName().endsWith(".class")) {
          try (var in = file.getInputStream(e)) {
            ClassModel c = ClassFile.of().parse(in.readAllBytes());
            classes.put(name(c), c);
          } catch (Exception bad) { }
        }
      }
    }
  }

  static String name(ClassModel c) { return c.thisClass().asInternalName(); }

  static final String MENU = "net/minecraft/world/inventory/AbstractContainerMenu";
  static final int DIGEST = 9000; // characters for one class

  static boolean extending(String of, String base) {
    for (int i = 0; of != null && i < 12; i++) {
      if (of.equals(base) || base.equals(MENU) && of.matches("net/minecraft/world/inventory/\\w+Menu")) return true; // also the game's own kinds
      ClassModel c = classes.get(of);
      of = c == null || c.superclass().isEmpty() ? null : c.superclass().get().asInternalName();
    }
    return false;
  }

  static String menus() {
    Map<String, String> screens = new HashMap<>(); // menu -> the class that draws it
    for (ClassModel c : classes.values()) for (MethodModel m : c.methods()) {
      String type = m.methodType().stringValue();
      if (!m.methodName().stringValue().equals("<init>") || !type.endsWith("Lnet/minecraft/world/entity/player/Inventory;Lnet/minecraft/network/chat/Component;)V")) continue;
      String menu = type.substring(2, type.indexOf(';'));
      if (extending(menu, MENU)) screens.putIfAbsent(menu, name(c));
    }
    StringBuilder out = new StringBuilder("{");
    for (String menu : new TreeSet<>(classes.keySet())) {
      if (!extending(menu, MENU)) continue;
      String screen = null;
      for (String of = menu; screen == null && classes.containsKey(of); of = classes.get(of).superclass().get().asInternalName()) screen = screens.get(of);
      if (out.length() > 1) out.append(",\n");
      out.append(text(menu.replace('/', '.'))).append(":{\"menu\":").append(text(digest(menu, MENU)));
      if (screen != null) out.append(",\"screen\":").append(text(digest(screen, "net/minecraft/client/gui/screens/inventory/AbstractContainerScreen")));
      out.append('}');
    }
    return out.append("}\n").toString();
  }

  // the numbers, texts, fields and calls of each method in order, the class' own first, then those above it
  static String digest(String of, String until) {
    StringBuilder out = new StringBuilder();
    for (; of != null && !of.equals(until) && classes.containsKey(of); of = classes.get(of).superclass().map(ClassEntry::asInternalName).orElse(null)) {
      ClassModel c = classes.get(of);
      out.append("class ").append(of.substring(of.lastIndexOf('/') + 1)).append('\n');
      for (MethodModel m : c.methods()) {
        if (m.code().isEmpty() || m.flags().has(AccessFlag.BRIDGE)) continue;
        StringBuilder line = new StringBuilder(" ").append(m.methodName().stringValue()).append(':');
        for (CodeElement e : m.code().get()) {
          if (e instanceof ConstantInstruction k && !"null".equals(String.valueOf(k.constantValue()))) line.append(' ').append(k.constantValue() instanceof String s ? "'" + s + "'" : k.constantValue());
          else if (e instanceof IncrementInstruction k) line.append(" +").append(k.constant());
          else if (e instanceof FieldInstruction f) line.append(' ').append(f.name().stringValue());
          else if (e instanceof InvokeInstruction i) line.append(' ').append(i.name().stringValue().equals("<init>") ? "new " + i.owner().asInternalName().replaceAll(".*/", "") : i.name().stringValue()).append("()");
          else if (e instanceof OperatorInstruction o) line.append(' ').append(o.opcode().name().toLowerCase(Locale.ROOT).substring(1));
          else if (e instanceof BranchInstruction) line.append(" ;");
          if (line.length() > 1200) break;
        }
        out.append(line).append('\n');
        if (out.length() > DIGEST) return out.substring(0, DIGEST);
      }
    }
    return out.toString();
  }

  static String text(String s) {
    StringBuilder out = new StringBuilder("\"");
    for (char c : s.toCharArray()) out.append(c == '"' || c == '\\' ? "\\" + c : c == '\n' ? "\\n" : c < 32 || c > 126 ? "?" : String.valueOf(c));
    return out.append('"').toString();
  }
}
