import { exists } from "@std/fs";
import { join } from "@std/path";
import { StoryContainer } from "@zachcp/molviewstory-types";
import { buildStory } from "./build.ts";

import { parse as parseYaml } from "@std/yaml";
import { walk } from "@std/fs";
import { basename, dirname, extname, relative } from "@std/path";

// Import the parseStoryFolder function from build.ts
async function parseStoryFolder(folderPath: string) {
  // We'll need to extract this function from build.ts or duplicate the logic
  // For now, let's use a simplified approach by calling buildStory indirectly

  console.error("Parsing story folder structure...");

  // Read main story.yaml
  const storyYamlPath = join(folderPath, "story.yaml");
  if (!(await exists(storyYamlPath))) {
    throw new Error("story.yaml not found in the root directory");
  }

  const storyYamlContent = await Deno.readTextFile(storyYamlPath);
  const storyData = parseYaml(storyYamlContent) as any;

  // Extract metadata
  const metadata = {
    title: storyData.metadata?.title || basename(folderPath),
  };

  console.error(`✓ Loaded story metadata: ${metadata.title}`);

  // Parse scenes
  const scenesDir = join(folderPath, "scenes");
  const scenes: any[] = [];

  if (await exists(scenesDir)) {
    const sceneNames: string[] = [];

    // Get all scene directories
    for await (const entry of Deno.readDir(scenesDir)) {
      if (entry.isDirectory) {
        sceneNames.push(entry.name);
      }
    }

    // Sort scene names to ensure consistent ordering
    sceneNames.sort();

    let sceneIndex = 0;
    for (const sceneName of sceneNames) {
      const sceneDir = join(scenesDir, sceneName);
      const scene = await parseSceneFolder(sceneDir, folderPath, sceneIndex);
      scenes.push(scene);
      console.error(`✓ Loaded scene: ${scene.header}`);
      sceneIndex++;
    }
  }

  if (scenes.length === 0) {
    console.error("⚠ Warning: No scenes found in the story");
  }

  // Parse assets
  const assets = await parseAssetsFolder(folderPath);

  // Read optional story.js file for global JavaScript
  const storyJsPath = join(folderPath, "story.js");
  let storyJavaScript = "";
  if (await exists(storyJsPath)) {
    storyJavaScript = await Deno.readTextFile(storyJsPath);
    console.error(
      `✓ Loaded story.js with ${storyJavaScript.length} characters`,
    );
  } else {
    console.error(
      "⚠ Warning: story.js not found, using empty story JavaScript",
    );
  }

  const javascript = storyJavaScript;

  const story = {
    metadata,
    javascript,
    scenes,
    assets,
  };

  console.error(`✓ Successfully parsed story with ${scenes.length} scenes`);
  return story;
}

async function parseSceneFolder(
  sceneDir: string,
  rootPath: string,
  sceneIndex: number,
) {
  const sceneName = basename(sceneDir);

  // Read scene YAML file
  const yamlPath = join(sceneDir, `${sceneName}.yaml`);
  if (!(await exists(yamlPath))) {
    throw new Error(
      `${sceneName}.yaml not found in scene directory: ${sceneName}`,
    );
  }

  const yamlContent = await Deno.readTextFile(yamlPath);
  const sceneData = parseYaml(yamlContent) as any;

  // Read scene description from MD file
  const mdPath = join(sceneDir, `${sceneName}.md`);
  let description = "";
  if (await exists(mdPath)) {
    description = await Deno.readTextFile(mdPath);
  } else {
    console.error(
      `⚠ Warning: ${sceneName}.md not found, using empty description`,
    );
  }

  // Read scene JavaScript from JS file
  const jsPath = join(sceneDir, `${sceneName}.js`);
  let javascript = "";
  if (await exists(jsPath)) {
    javascript = await Deno.readTextFile(jsPath);
  } else {
    console.error(
      `⚠ Warning: ${sceneName}.js not found, using empty JavaScript`,
    );
  }

  // Extract camera configuration if present
  let camera;
  if (sceneData.camera) {
    camera = {
      mode: sceneData.camera.mode || "perspective",
      target: sceneData.camera.target || [0, 0, 0],
      position: sceneData.camera.position || [10, 10, 10],
      up: sceneData.camera.up || [0, 1, 0],
      fov: sceneData.camera.fov || 45,
    };
  }

  const scene = {
    id: `scene_${sceneIndex + 1}`,
    header: sceneData.header || sceneName,
    key: sceneData.key || sceneName,
    description,
    javascript,
    camera,
    linger_duration_ms: sceneData.linger_duration_ms || 5000,
    transition_duration_ms: sceneData.transition_duration_ms || 1000,
  };

  return scene;
}

async function parseAssetsFolder(rootPath: string) {
  const assetsDir = join(rootPath, "assets");

  if (!(await exists(assetsDir))) {
    console.error("⚠ Warning: assets/ directory not found");
    return [];
  }

  const assets: any[] = [];

  // Walk through assets directory
  for await (const entry of walk(assetsDir, { includeDirs: false })) {
    const relativePath = relative(rootPath, entry.path);
    const rawContent = await Deno.readFile(entry.path);

    // Create content class that extends Uint8Array with toBase64 method
    class ContentWithBase64 extends Uint8Array {
      toBase64() {
        return btoa(String.fromCharCode.apply(null, Array.from(this)));
      }
    }

    const content = new ContentWithBase64(rawContent);

    assets.push({
      name: relativePath,
      content,
    });

    console.error(`✓ Loaded asset: ${relativePath}`);
  }

  return assets;
}

export async function watchStory(
  folderPath: string,
  options: { port?: number } = {},
): Promise<{ cleanup: () => Promise<void> }> {
  const port = options.port || 8080;

  // Validate port
  if (port < 1 || port > 65535) {
    throw new Error("Port must be a number between 1 and 65535");
  }

  console.error(`Starting watch server for: ${folderPath}`);
  console.error(`Server will be available at: http://localhost:${port}`);

  // Validate folder exists
  if (!(await exists(folderPath))) {
    throw new Error(`Folder '${folderPath}' does not exist`);
  }

  const stat = await Deno.stat(folderPath);
  if (!stat.isDirectory) {
    throw new Error(`'${folderPath}' is not a directory`);
  }

  let currentHtml = "";
  let isBuilding = false;

  // Function to rebuild the story and generate HTML
  async function rebuildStory(): Promise<void> {
    if (isBuilding) return;

    isBuilding = true;
    try {
      console.error("\n🔄 Rebuilding story...");

      // Parse the story structure
      const story = await parseStoryFolder(folderPath);

      // Create StoryContainer with the parsed story
      const storyContainer = new StoryContainer(story);

      // Generate HTML using the new method (should auto-detect MVSX format)
      currentHtml = await storyContainer.generateStoriesHtml({
        title: story.metadata?.title,
      });

      console.error("✅ Story rebuilt successfully");
    } catch (error) {
      console.error(
        `❌ Failed to rebuild story: ${error instanceof Error ? error.message : error}`,
      );
      // Keep the current HTML on error
    } finally {
      isBuilding = false;
    }
  }

  // Initial build
  await rebuildStory();

  // Set up file watcher
  const watcher = Deno.watchFs(folderPath);
  let watcherClosed = false;

  // Debounce rebuilds to avoid excessive rebuilding
  let rebuildTimeout: number | undefined;

  // Start the file watcher in the background
  const watcherPromise = (async () => {
    try {
      for await (const event of watcher) {
        if (watcherClosed) break;

        if (
          event.kind === "modify" ||
          event.kind === "create" ||
          event.kind === "remove"
        ) {
          console.error(
            `📝 File change detected: ${event.kind} - ${event.paths.join(", ")}`,
          );

          // Clear any existing timeout
          if (rebuildTimeout) {
            clearTimeout(rebuildTimeout);
          }

          // Debounce rebuilds (wait 500ms after last change)
          rebuildTimeout = setTimeout(() => {
            rebuildStory();
          }, 500);
        }
      }
    } catch (error) {
      if (!watcherClosed) {
        console.error("Watcher error:", error);
      }
    }
  })();

  // HTTP Server
  const server = Deno.serve({ port }, async (req: Request) => {
    const url = new URL(req.url);

    // Handle CORS preflight requests
    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 200,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, OPTIONS",
          "access-control-allow-headers": "Content-Type",
        },
      });
    }

    if (url.pathname === "/" || url.pathname.endsWith(".html")) {
      return new Response(currentHtml, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache, no-store, must-revalidate",
        },
      });
    }

    // Serve assets from the assets folder
    if (url.pathname.startsWith("/assets/")) {
      const assetPath = join(folderPath, url.pathname.substring(1)); // Remove leading slash

      try {
        if (await exists(assetPath)) {
          const stat = await Deno.stat(assetPath);
          if (stat.isFile) {
            const content = await Deno.readFile(assetPath);

            // Determine content type based on file extension
            const ext = extname(assetPath).toLowerCase();
            let contentType = "application/octet-stream";
            if (ext === ".pdb") contentType = "text/plain";
            else if (ext === ".mol2") contentType = "text/plain";
            else if (ext === ".sdf") contentType = "text/plain";
            else if (ext === ".cif") contentType = "text/plain";
            else if (ext === ".bcif") contentType = "application/octet-stream";

            return new Response(content, {
              headers: {
                "content-type": contentType,
                "cache-control": "no-cache, no-store, must-revalidate",
                "access-control-allow-origin": "*",
                "access-control-allow-methods": "GET, OPTIONS",
                "access-control-allow-headers": "Content-Type",
              },
            });
          }
        }
      } catch (error) {
        console.error(`Error serving asset ${assetPath}:`, error);
      }
    }

    // Serve assets from root path (for assets like /1fab.pdb)
    if (url.pathname !== "/" && !url.pathname.includes("..")) {
      const assetPath = join(folderPath, "assets", url.pathname.substring(1)); // Remove leading slash and look in assets folder

      try {
        if (await exists(assetPath)) {
          const stat = await Deno.stat(assetPath);
          if (stat.isFile) {
            const content = await Deno.readFile(assetPath);

            // Determine content type based on file extension
            const ext = extname(assetPath).toLowerCase();
            let contentType = "application/octet-stream";
            if (ext === ".pdb") contentType = "text/plain";
            else if (ext === ".mol2") contentType = "text/plain";
            else if (ext === ".sdf") contentType = "text/plain";
            else if (ext === ".cif") contentType = "text/plain";
            else if (ext === ".bcif") contentType = "application/octet-stream";

            return new Response(content, {
              headers: {
                "content-type": contentType,
                "cache-control": "no-cache, no-store, must-revalidate",
                "access-control-allow-origin": "*",
                "access-control-allow-methods": "GET, OPTIONS",
                "access-control-allow-headers": "Content-Type",
              },
            });
          }
        }
      } catch (error) {
        console.error(`Error serving root asset ${assetPath}:`, error);
      }
    }

    // Handle other requests with a simple 404
    return new Response("Not Found", { status: 404 });
  });

  console.error(`🚀 Watch server started on http://localhost:${port}`);
  console.error("👀 Watching for file changes...");
  console.error("Press Ctrl+C to stop");

  // Return cleanup function for testing
  const cleanup = async () => {
    watcherClosed = true;
    try {
      watcher.close();
    } catch (error) {
      // Ignore close errors
    }
    try {
      await server.shutdown();
    } catch (error) {
      // Ignore shutdown errors
    }
    if (rebuildTimeout) {
      clearTimeout(rebuildTimeout);
    }
  };

  // In production, wait for server to finish
  if (Deno.env.get("DENO_TESTING") !== "true") {
    await server.finished;
  }

  return { cleanup };
}
