// Compiled only with -D MOTOR_SYNTHETIC_TEST. A synthetic Core Graphics frame
// passes through the real timing gate, pixel mapping, PNG and pipe encoders.
private func runFixture() {
    let opts = Options(["--app","org.example.workspace","--window","23","--seconds","20","--peek"])!
    let geometry = Geometry(CGRect(x:-128, y:40, width:640, height:360))!
    let ctx = CGContext(data:nil, width:640, height:360, bitsPerComponent:8, bytesPerRow:640*4,
                        space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue)!
    func sample(_ t: Int, _ x: Int, _ pressed: Bool) -> Sample {
        ctx.setFillColor(gray:0.16,alpha:1)
        ctx.fill(CGRect(x:0,y:0,width:640,height:360))
        ctx.setFillColor(red:pressed ? 0.90 : 0.12,green:0.40,blue:pressed ? 0.12 : 0.90,alpha:1)
        ctx.fillEllipse(in:CGRect(x:x-22,y:360-105-22,width:44,height:44))
        ctx.setFillColor(gray:1,alpha:1)
        ctx.fill(CGRect(x:x-2,y:360-105-10,width:5,height:20))
        ctx.fill(CGRect(x:x-10,y:360-105-2,width:20,height:5))
        return Sample(ctx.makeImage()!,start:t-10,at:t)!
    }
    var gate = Gate(geometry:geometry,allowPeek:true,quiet:400)
    func push(_ s: Sample) {
        if let out = gate.push(s,gate.generation) {
            send(packet(out,geometry,opts,56)!)
        }
    }
    for (i,x) in [125,311,420].enumerated() {
        let now = 1000+2000*i
        push(sample(now,x,false))
        push(sample(now+100,x,false))
        if i == 2 { break }
        let p = CGPoint(x:x-128,y:40+105)
        gate.down(p,now+200)
        gate.up(p,now+230)
        push(sample(now+550,x,true))
        push(sample(now+670,x,true))
    }
}
runFixture()
