import CoreGraphics
import DMRender
import Foundation
import Metal
import QuartzCore

/// The dense backend: discs, squares and bars from `MarkBatch`es as instanced quads, antialiased
/// with a distance field in the fragment shader (docs/mac/architecture.md §7.1, appendix C).
///
/// It draws into any `MTLTexture` (offscreen, no window) or a `CAMetalLayer`'s drawable. The
/// result is premultiplied, transparent where nothing is drawn, so it lays over the Core
/// Graphics layer that has the background and gridlines. Colours are blended as stored, in sRGB,
/// as Core Graphics blends into its sRGB bitmaps, so the two agree.
///
/// A `Sendable` wrapper over Metal's thread-safe objects: the device, the queue and the
/// pipeline state may be used from any thread, and each draw makes its own buffers and command
/// buffer.
public final class MetalMarkRenderer: @unchecked Sendable {
    /// The one renderer on the system's default device, or nil when this Mac has no Metal device
    /// (a CI runner without a GPU, a virtual machine). Callers fall back to Core Graphics.
    public static let shared: MetalMarkRenderer? = MetalMarkRenderer()

    public static let pixelFormat = MTLPixelFormat.bgra8Unorm

    public let device: any MTLDevice
    private let queue: any MTLCommandQueue
    private let pipeline: any MTLRenderPipelineState

    public init?(device: (any MTLDevice)? = MTLCreateSystemDefaultDevice()) {
        guard let device, let queue = device.makeCommandQueue(),
            let library = try? device.makeLibrary(source: DenseShaders.source, options: nil),
            let vertex = library.makeFunction(name: "dense_vertex"),
            let fragment = library.makeFunction(name: "dense_fragment")
        else { return nil }
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = vertex
        descriptor.fragmentFunction = fragment
        let attachment = descriptor.colorAttachments[0]!
        attachment.pixelFormat = Self.pixelFormat
        // Premultiplied "over"
        attachment.isBlendingEnabled = true
        attachment.rgbBlendOperation = .add
        attachment.alphaBlendOperation = .add
        attachment.sourceRGBBlendFactor = .one
        attachment.sourceAlphaBlendFactor = .one
        attachment.destinationRGBBlendFactor = .oneMinusSourceAlpha
        attachment.destinationAlphaBlendFactor = .oneMinusSourceAlpha
        guard let pipeline = try? device.makeRenderPipelineState(descriptor: descriptor) else {
            return nil
        }
        self.device = device
        self.queue = queue
        self.pipeline = pipeline
    }

    // MARK: Frame

    /// The instances and palette of a scene's dense batches, ready to draw. Building it is the
    /// CPU's share of a frame (the benchmark reports it as "build"); drawing it is the GPU's.
    public struct Frame {
        let buffer: any MTLBuffer
        let palette: [SIMD4<Float>]
        /// One per dense batch: where its instances start, how many, and what it needs
        let runs: [Run]
        let scale: Double
        let width: Double
        let height: Double

        struct Run {
            var offset: Int
            var count: Int
            var style: DenseBatchStyle
            /// In points; nil for no clipping
            var clip: Rect?
        }
    }

    /// Builds the instance buffer for `marks.batches` of `scene`. nil if the buffer can't be made.
    public func makeFrame(_ scene: Scene, marks: DenseMarks, scale: Double) -> Frame? {
        guard !marks.isEmpty else { return nil }
        let stride = MemoryLayout<DenseInstance>.stride
        let per = marks.batches.map { scene.marks[$0].count }
        let capacity = per.reduce(0, +)
        guard
            let buffer = device.makeBuffer(
                length: max(stride, capacity * stride), options: .storageModeShared)
        else { return nil }
        let base = buffer.contents().bindMemory(to: DenseInstance.self, capacity: capacity)

        var palette: [SIMD4<Float>] = []
        palette.reserveCapacity(scene.palette.count)
        for css in scene.palette { palette.append(Self.premultiplied(css)) }

        var runs: [Frame.Run] = []
        var cursor = 0
        for index in marks.batches {
            let batch = scene.marks[index]
            let instances = DenseInstance.instances(of: batch)
            (base + cursor).update(from: instances, count: instances.count)
            // A rectangle's outline is an inset, already in the instances; discs and squares
            // are stroked in the shader
            var width = Float(0)
            var stroke = SIMD4<Float>.zero
            if batch.kind != .rect, let outline = batch.outline {
                width = Float(batch.outlineWidth)
                stroke = Self.premultiplied(outline)
            }
            let pane = scene.panes[batch.pane]
            runs.append(
                Frame.Run(
                    offset: cursor * stride, count: instances.count,
                    style: DenseBatchStyle(stroke: stroke, strokeWidth: width),
                    clip: pane.clip ? pane.rect : nil))
            cursor += instances.count
        }
        return Frame(
            buffer: buffer, palette: palette, runs: runs, scale: scale, width: scene.width,
            height: scene.height)
    }

    static func premultiplied(_ css: String) -> SIMD4<Float> {
        let c = (CSSColor(css) ?? CSSColor(r: 255, g: 0, b: 255)).components
        let a = Float(c.a)
        return SIMD4(Float(c.r) * a, Float(c.g) * a, Float(c.b) * a, a)
    }

    // MARK: Drawing

    /// Encodes `frame` into a render pass on `target`, cleared to transparent first, and commits.
    /// Returns the command buffer so the caller can wait on it or present with it.
    @discardableResult
    func draw(
        _ frame: Frame, to target: any MTLTexture,
        before commit: ((any MTLCommandBuffer) -> Void)? = nil
    ) -> (any MTLCommandBuffer)? {
        guard let commands = queue.makeCommandBuffer() else { return nil }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = target
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        pass.colorAttachments[0].storeAction = .store
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return nil }
        encoder.setRenderPipelineState(pipeline)
        let viewport = SIMD2<Float>(Float(target.width), Float(target.height))
        let palette = frame.palette
        palette.withUnsafeBytes {
            encoder.setVertexBytes($0.baseAddress!, length: $0.count, index: 1)
        }
        for run in frame.runs where run.count > 0 {
            var batch = BatchUniforms(
                stroke: run.style.stroke, strokeWidth: run.style.strokeWidth * Float(frame.scale),
                viewport: viewport,
                scale: Float(frame.scale))
            encoder.setVertexBytes(&batch, length: MemoryLayout<BatchUniforms>.stride, index: 2)
            encoder.setFragmentBytes(&batch, length: MemoryLayout<BatchUniforms>.stride, index: 2)
            encoder.setVertexBuffer(frame.buffer, offset: run.offset, index: 0)
            encoder.setScissorRect(Self.scissor(run.clip, scale: frame.scale, in: target))
            encoder.drawPrimitives(
                type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: run.count)
        }
        encoder.endEncoding()
        commit?(commands)
        commands.commit()
        return commands
    }

    /// Matches `BatchUniforms` in the shader (`Batch`)
    struct BatchUniforms {
        var stroke: SIMD4<Float>
        var strokeWidth: Float
        var viewport: SIMD2<Float>
        var scale: Float
    }

    private static func scissor(_ clip: Rect?, scale: Double, in target: any MTLTexture)
        -> MTLScissorRect
    {
        guard let clip else {
            return MTLScissorRect(x: 0, y: 0, width: target.width, height: target.height)
        }
        let x0 = max(0, Int((clip.x * scale).rounded(.down)))
        let y0 = max(0, Int((clip.y * scale).rounded(.down)))
        let x1 = min(target.width, Int(((clip.x + clip.width) * scale).rounded(.up)))
        let y1 = min(target.height, Int(((clip.y + clip.height) * scale).rounded(.up)))
        return MTLScissorRect(x: x0, y: y0, width: max(0, x1 - x0), height: max(0, y1 - y0))
    }

    // MARK: Offscreen

    /// The size of the scene in pixels at `scale`
    static func pixelSize(_ scene: Scene, scale: Double) -> (width: Int, height: Int) {
        (
            max(1, Int((scene.width * scale).rounded())),
            max(1, Int((scene.height * scale).rounded()))
        )
    }

    /// An offscreen texture the dense marks are drawn into: no window, no layer
    public func makeTexture(width: Int, height: Int) -> (any MTLTexture)? {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: Self.pixelFormat, width: width, height: height, mipmapped: false)
        descriptor.usage = [.renderTarget, .shaderRead]
        descriptor.storageMode = device.hasUnifiedMemory ? .shared : .managed
        return device.makeTexture(descriptor: descriptor)
    }

    /// Draws the dense marks into a new texture and waits for the GPU. The texture is transparent
    /// where there is no mark.
    public func renderTexture(
        _ scene: Scene, marks: DenseMarks, scale: Double
    ) -> (any MTLTexture)? {
        guard let frame = makeFrame(scene, marks: marks, scale: scale) else { return nil }
        let size = Self.pixelSize(scene, scale: scale)
        guard let texture = makeTexture(width: size.width, height: size.height),
            let commands = draw(
                frame, to: texture,
                before: { commands in
                    #if os(macOS)
                        if !self.device.hasUnifiedMemory,
                            let blit = commands.makeBlitCommandEncoder()
                        {
                            blit.synchronize(resource: texture)
                            blit.endEncoding()
                        }
                    #endif
                })
        else { return nil }
        commands.waitUntilCompleted()
        return commands.status == .completed ? texture : nil
    }

    /// The dense marks as a transparent picture, `scale` pixels per point, top row first
    public func renderImage(_ scene: Scene, marks: DenseMarks, scale: Double) -> CGImage? {
        guard let texture = renderTexture(scene, marks: marks, scale: scale) else { return nil }
        return Self.image(from: texture)
    }

    /// Reads a finished texture back as a premultiplied sRGB image
    static func image(from texture: any MTLTexture) -> CGImage? {
        let width = texture.width
        let height = texture.height
        let bytesPerRow = width * 4
        var bytes = [UInt8](repeating: 0, count: bytesPerRow * height)
        bytes.withUnsafeMutableBytes {
            texture.getBytes(
                $0.baseAddress!, bytesPerRow: bytesPerRow,
                from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
        }
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
            let provider = CGDataProvider(data: Data(bytes) as CFData)
        else { return nil }
        return CGImage(
            width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32,
            bytesPerRow: bytesPerRow, space: space,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue)
                .union(.byteOrder32Little),
            provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }
}
