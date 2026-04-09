"""
Convert SuperSplat compressed PLY to standard PLY format.
Exact algorithm from PlayCanvas SplatCompressedIterator.
"""
import struct
import numpy as np
import sys
from pathlib import Path

SH_C0 = 0.28209479177387814


def convert(input_path, output_path):
    with open(input_path, 'rb') as f:
        # Parse header
        while True:
            line = f.readline().decode('ascii').strip()
            if line == 'end_header':
                break

        num_chunks = 2735
        num_vertices = 700000
        chunk_props = 18  # 18 floats per chunk

        # Read chunks
        chunk_data = np.frombuffer(f.read(num_chunks * chunk_props * 4), dtype=np.float32)
        chunk_data = chunk_data.reshape(num_chunks, chunk_props)

        # Read vertex data (4 uint32 per vertex)
        vertex_data = np.frombuffer(f.read(num_vertices * 4 * 4), dtype=np.uint32)
        vertex_data = vertex_data.reshape(num_vertices, 4)

    print(f"Chunks: {num_chunks}, Vertices: {num_vertices}")

    # Allocate output arrays
    positions = np.zeros((num_vertices, 3), dtype=np.float32)
    scales = np.zeros((num_vertices, 3), dtype=np.float32)
    rotations = np.zeros((num_vertices, 4), dtype=np.float32)
    colors = np.zeros((num_vertices, 4), dtype=np.float32)  # f_dc_0,1,2 + opacity

    for i in range(num_vertices):
        ci = (i // 256)  # chunk index
        if ci >= num_chunks:
            ci = num_chunks - 1
        chunk = chunk_data[ci]

        packed_pos = int(vertex_data[i, 0])
        packed_rot = int(vertex_data[i, 1])
        packed_scale = int(vertex_data[i, 2])
        packed_color = int(vertex_data[i, 3])

        # Unpack position: 11-10-11 bits
        px = ((packed_pos >> 21) & 0x7FF) / 2047.0
        py = ((packed_pos >> 11) & 0x3FF) / 1023.0
        pz = (packed_pos & 0x7FF) / 2047.0

        positions[i, 0] = chunk[0] * (1 - px) + chunk[3] * px
        positions[i, 1] = chunk[1] * (1 - py) + chunk[4] * py
        positions[i, 2] = chunk[2] * (1 - pz) + chunk[5] * pz

        # Unpack scale: 11-10-11 bits
        sx = ((packed_scale >> 21) & 0x7FF) / 2047.0
        sy = ((packed_scale >> 11) & 0x3FF) / 1023.0
        sz = (packed_scale & 0x7FF) / 2047.0

        scales[i, 0] = chunk[6] * (1 - sx) + chunk[9] * sx
        scales[i, 1] = chunk[7] * (1 - sy) + chunk[10] * sy
        scales[i, 2] = chunk[8] * (1 - sz) + chunk[11] * sz

        # Unpack rotation: 2-bit selector + 3x10-bit components
        norm = 1.0 / (np.sqrt(2.0) * 0.5)
        a = (((packed_rot >> 20) & 0x3FF) / 1023.0 - 0.5) * norm
        b = (((packed_rot >> 10) & 0x3FF) / 1023.0 - 0.5) * norm
        c_val = ((packed_rot & 0x3FF) / 1023.0 - 0.5) * norm
        m = np.sqrt(max(0.0, 1.0 - (a*a + b*b + c_val*c_val)))

        selector = (packed_rot >> 30) & 0x3
        if selector == 0:
            rotations[i] = [m, a, b, c_val]  # w,x,y,z -> PlayCanvas: x,y,z,w
        elif selector == 1:
            rotations[i] = [a, m, b, c_val]
        elif selector == 2:
            rotations[i] = [a, b, m, c_val]
        else:
            rotations[i] = [a, b, c_val, m]

        # Unpack color: 8-8-8-8 RGBA
        cr = ((packed_color >> 24) & 0xFF) / 255.0
        cg = ((packed_color >> 16) & 0xFF) / 255.0
        cb = ((packed_color >> 8) & 0xFF) / 255.0
        ca = (packed_color & 0xFF) / 255.0

        # Lerp with chunk color bounds
        cr = chunk[12] * (1 - cr) + chunk[15] * cr
        cg = chunk[13] * (1 - cg) + chunk[16] * cg
        cb = chunk[14] * (1 - cb) + chunk[17] * cb

        # Convert to SH DC coefficient space
        colors[i, 0] = (cr - 0.5) / SH_C0
        colors[i, 1] = (cg - 0.5) / SH_C0
        colors[i, 2] = (cb - 0.5) / SH_C0
        # Opacity to logit
        ca = max(1e-6, min(1 - 1e-6, ca))
        colors[i, 3] = -np.log(1.0 / ca - 1.0) if 0 < ca < 1 else (40.0 if ca >= 1 else -40.0)

        if i % 100000 == 0:
            print(f"  {i}/{num_vertices}")

    print(f"Position range:")
    print(f"  X: {positions[:,0].min():.3f} to {positions[:,0].max():.3f}")
    print(f"  Y: {positions[:,1].min():.3f} to {positions[:,1].max():.3f}")
    print(f"  Z: {positions[:,2].min():.3f} to {positions[:,2].max():.3f}")

    # Write standard PLY
    print(f"Writing to {output_path}...")
    with open(output_path, 'wb') as out:
        header = f"""ply
format binary_little_endian 1.0
element vertex {num_vertices}
property float x
property float y
property float z
property float scale_0
property float scale_1
property float scale_2
property float rot_0
property float rot_1
property float rot_2
property float rot_3
property float f_dc_0
property float f_dc_1
property float f_dc_2
property float opacity
end_header
"""
        out.write(header.encode('ascii'))

        # Write all vertex data
        for i in range(num_vertices):
            out.write(struct.pack('<3f', *positions[i]))
            out.write(struct.pack('<3f', *scales[i]))
            # rot_0=w, rot_1=x, rot_2=y, rot_3=z (PlayCanvas order)
            out.write(struct.pack('<4f', rotations[i,3], rotations[i,0], rotations[i,1], rotations[i,2]))
            out.write(struct.pack('<4f', *colors[i]))

            if i % 200000 == 0 and i > 0:
                print(f"  Writing {i}/{num_vertices}")

    size = Path(output_path).stat().st_size
    print(f"Done! {size / 1024 / 1024:.1f} MB")


if __name__ == '__main__':
    inp = sys.argv[1] if len(sys.argv) > 1 else 'public/models/room-scan.ply'
    out = sys.argv[2] if len(sys.argv) > 2 else 'public/models/room-scan-standard.ply'
    convert(inp, out)
