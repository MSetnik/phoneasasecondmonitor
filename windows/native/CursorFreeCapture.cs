using System;
using System.IO;
using System.Runtime.InteropServices;

// GDI exposes the virtual display pixels without the system cursor. A request
// from the encoder fetches one frame; no raw frame is queued for a slow reader.
internal static class CursorFreeCapture {
    [StructLayout(LayoutKind.Sequential)]
    struct BitmapInfo {
        public uint size; public int width, height; public ushort planes, depth;
        public uint compression, bytes; public int xDensity,yDensity; public uint colors,important;
    }
    [DllImport("gdi32", CharSet=CharSet.Unicode)] static extern IntPtr CreateDC(string driver,string device,string output,IntPtr init);
    [DllImport("gdi32")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32")] static extern IntPtr CreateDIBSection(IntPtr dc,ref BitmapInfo info,uint usage,out IntPtr bits,IntPtr section,uint offset);
    [DllImport("gdi32")] static extern IntPtr SelectObject(IntPtr dc,IntPtr obj);
    [DllImport("gdi32")] static extern bool BitBlt(IntPtr dest,int x,int y,int w,int h,IntPtr source,int sx,int sy,uint flags);
    [DllImport("gdi32")] static extern bool GdiFlush();
    [DllImport("msvcrt",CallingConvention=CallingConvention.Cdecl)]
    static extern int memcmp(IntPtr a,IntPtr b,UIntPtr count);
    [DllImport("gdi32")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32")] static extern bool DeleteObject(IntPtr obj);

    internal static int Run(string name,int width,int height) {
        var area=Adapter.Current();
        if(area==null || area.name!=name || area.width!=width || area.height!=height)return 1;
        var info=new BitmapInfo{size=40,width=width,height=-height,planes=1,depth=32};
        IntPtr source=CreateDC("DISPLAY",name,null,IntPtr.Zero), memory=IntPtr.Zero, image=IntPtr.Zero, old=IntPtr.Zero,bits;
        try {
            if(source==IntPtr.Zero)return 1;
            memory=CreateCompatibleDC(source);if(memory==IntPtr.Zero)return 1;
            image=CreateDIBSection(source,ref info,0,out bits,IntPtr.Zero,0);
            if(image==IntPtr.Zero || bits==IntPtr.Zero)return 1;
            old=SelectObject(memory,image);
            if(old==IntPtr.Zero || old==new IntPtr(-1))return 1;
            var bytes=new byte[checked(width*height*4)];
            var previous=GCHandle.Alloc(bytes,GCHandleType.Pinned);
            try {
                bool first=true;
                using(var input=Console.OpenStandardInput())
                using(var output=Console.OpenStandardOutput()){
                    while(input.ReadByte()==1){
                        if(!BitBlt(memory,0,0,width,height,source,0,0,0x40CC0020) || !GdiFlush())return 1;
                        bool changed=first || memcmp(bits,previous.AddrOfPinnedObject(),(UIntPtr)(uint)bytes.Length)!=0;
                        output.WriteByte(changed?(byte)1:(byte)0);
                        if(changed){
                            Marshal.Copy(bits,bytes,0,bytes.Length);
                            output.Write(bytes,0,bytes.Length);
                            first=false;
                        }
                        output.Flush();
                    }
                }
            } finally {previous.Free();}
            return 0;
        } finally {
            if(old!=IntPtr.Zero && old!=new IntPtr(-1))SelectObject(memory,old);
            if(image!=IntPtr.Zero)DeleteObject(image);
            if(memory!=IntPtr.Zero)DeleteDC(memory);
            if(source!=IntPtr.Zero)DeleteDC(source);
        }
    }
}
