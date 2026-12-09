// 浏览器宿主保留此场景、相机和锚点。常改的画面对象放在下方独立部件中。
export function createScene({THREE, surface}) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x102539);
  const aspect = surface.width / surface.height;
  const halfHeight = 3.6;
  const flat = surface.dimension === '2d';
  const camera = flat
    ? new THREE.OrthographicCamera(-halfHeight * aspect, halfHeight * aspect, halfHeight, -halfHeight, .1, 100)
    : new THREE.PerspectiveCamera(40, aspect, .1, 100);
  camera.position.set(...(flat ? [0, 0, 10] : [2, 5, 11]));
  camera.lookAt(0, 0, 0);

  const actor = new THREE.Group();
  scene.add(actor);
  return {scene, camera, anchors: {actor}, update(frame) {
    actor.position.set((frame.player.x - 320) / 50, (180 - frame.player.y) / 50, 0);
  }};
}

function addBox(THREE, group, resources, color) {
  const geometry = resources.own(new THREE.BoxGeometry(1, 1, 1));
  const material = resources.own(new THREE.MeshStandardMaterial({color, roughness: .6}));
  const mesh = new THREE.Mesh(geometry, material);
  group.add(mesh);
  return mesh;
}

function createTrack({THREE, group, resources}) {
  const track = addBox(THREE, group, resources, 0x294555);
  track.scale.set(12.8, .16, 2.4);
  track.position.y = -.46;
  return {update() {}};
}

function createPlayer({THREE, group, resources, surface}) {
  const player = addBox(THREE, group, resources, 0x71e4d6);
  // 2D 玩家宽 24 像素，中心与场地边缘至少相隔 12 像素。
  player.scale.setScalar(surface.dimension === '2d' ? 24 / 50 : .68);
  return {parent: 'actor', update() {}};
}

function createLamp({THREE, group}) {
  group.add(new THREE.HemisphereLight(0xffffff, 0x7891a3, 1.5));
  const sun = new THREE.DirectionalLight(0xffeedc, 2);
  sun.position.set(-3, 5, 4);
  group.add(sun);
  return {update() {}};
}

export const renderParts = {track: createTrack, player: createPlayer, lamp: createLamp};
