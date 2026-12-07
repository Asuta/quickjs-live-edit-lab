// Trusted browser code. The module owns its scene and the host owns the game loop.
export function createScene({THREE,surface,resources}) {
  const scene=new THREE.Scene();
  scene.background=new THREE.Color(0x102539);
  const aspect=surface.width/surface.height;
  const halfHeight=3.6;
  const flat=surface.dimension==='2d';
  const camera=flat ? new THREE.OrthographicCamera(-halfHeight*aspect,halfHeight*aspect,halfHeight,-halfHeight,.1,100)
    : new THREE.PerspectiveCamera(40,aspect,.1,100);
  // 若改用平滑跟随镜头，请将镜头实际跟到的位置和朝向保存在玩法状态中并随帧传给相机，以便热更新后延续原视角。
  camera.position.set(...(flat?[0,0,10]:[2,5,11]));camera.lookAt(0,0,0);
  scene.add(new THREE.HemisphereLight(0xffffff,0x7891a3,1.5));
  const sun=new THREE.DirectionalLight(0xffeedc,2);
  sun.position.set(-3,5,4);scene.add(sun);
  const geometry=resources.own(new THREE.BoxGeometry(1,1,1));
  const box=(color,w,h,d)=>{
    const material=resources.own(new THREE.MeshStandardMaterial({color,roughness:.6}));
    const mesh=new THREE.Mesh(geometry,material);mesh.scale.set(w,h,d);scene.add(mesh);return mesh;
  };
  const track=box(0x294555,12.8,.16,2.4);track.position.y=-.46;
  // The 2D player is 24 game pixels wide and its center stops 12 pixels from either edge.
  const size=flat?24/50:.68;
  const player=box(0x71e4d6,size,size,size);
  return {scene,camera,update(frame){player.position.set((frame.player.x-320)/50,(180-frame.player.y)/50,0);}};
}
