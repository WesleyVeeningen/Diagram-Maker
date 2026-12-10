// The Metal shader as source, compiled once at run time with `makeLibrary(source:)`. SwiftPM's
// command-line build does not compile `.metal` files into a library, so a resource would make
// `swift build` and `swift test` differ from the Xcode build. The source is ~70 lines.

enum DenseShaders {
    static let source = """
        #include <metal_stdlib>
        using namespace metal;

        // One mark. Matches `DenseInstance` in DenseInstance.swift: 32 bytes.
        struct Instance {
            float4 rect;     // x, y, width, height in points, y down
            ushort4 radii;   // corner radii in 1/256 pt: top left, top right, bottom right, bottom left
            uint color;      // index into the palette
            uint kind;       // 0 rounded rectangle, 1 disc
        };

        // Per draw call (one mark batch)
        struct Batch {
            float4 stroke;     // premultiplied colour of the outline
            float strokeWidth; // px, 0 for none
            float2 viewport;   // px
            float scale;       // px per point
        };

        struct Varyings {
            float4 position [[position]];
            float2 local;               // px from the mark's centre
            float2 half_size [[flat]];  // px
            float4 radii [[flat]];      // px
            float4 fill [[flat]];       // premultiplied
            uint kind [[flat]];
        };

        vertex Varyings dense_vertex(
            uint vertex_id [[vertex_id]], uint instance_id [[instance_id]],
            const device Instance *instances [[buffer(0)]],
            constant float4 *palette [[buffer(1)]],
            constant Batch &batch [[buffer(2)]])
        {
            Instance m = instances[instance_id];
            float2 corner = float2(vertex_id & 1, vertex_id >> 1);   // triangle strip: 0,0 1,0 0,1 1,1
            float2 size = m.rect.zw * batch.scale;
            float2 centre = (m.rect.xy + m.rect.zw * 0.5) * batch.scale;
            // Room for the edge's antialiasing and for the outline's outer half
            float2 half_size = size * 0.5;
            float2 reach = half_size + (1.0 + batch.strokeWidth * 0.5);
            float2 local = (corner * 2.0 - 1.0) * reach;
            float2 px = centre + local;
            Varyings out;
            out.position = float4(px.x / batch.viewport.x * 2.0 - 1.0,
                                  1.0 - px.y / batch.viewport.y * 2.0, 0.0, 1.0);
            out.local = local;
            out.half_size = half_size;
            out.radii = float4(m.radii) / 256.0 * batch.scale;
            out.fill = palette[m.color];
            out.kind = m.kind;
            return out;
        }

        // Signed distance to the mark's edge in px: negative inside
        static float edge(Varyings in) {
            if (in.kind == 1) {
                return length(in.local) - min(in.half_size.x, in.half_size.y);
            }
            float4 r = in.radii;   // tl, tr, br, bl; y grows downwards
            float radius = in.local.x > 0.0 ? (in.local.y > 0.0 ? r.z : r.y)
                                            : (in.local.y > 0.0 ? r.w : r.x);
            float2 q = abs(in.local) - in.half_size + radius;
            return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - radius;
        }

        fragment float4 dense_fragment(Varyings in [[stage_in]], constant Batch &batch [[buffer(2)]]) {
            float d = edge(in);
            float cover = saturate(0.5 - d);
            float4 color = in.fill * cover;
            if (batch.strokeWidth > 0.0) {
                // The outline is centred on the edge, drawn over the fill
                float stroke_cover = saturate(0.5 - (abs(d) - batch.strokeWidth * 0.5));
                color = batch.stroke * stroke_cover + color * (1.0 - batch.stroke.a * stroke_cover);
            }
            return color;
        }
        """
}
