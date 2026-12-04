using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace Dayflow.Windows
{
    internal class DayflowForm : Form
    {
        private readonly List<Font> _fonts = new List<Font>();
        private Icon _icon;

        protected Font NewFont(string family, float size, FontStyle style = FontStyle.Regular)
        {
            Font font = new Font(family, size, style, GraphicsUnit.Point);
            _fonts.Add(font);
            return font;
        }

        protected void LoadAppIcon()
        {
            try { Icon = _icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
            catch (System.ArgumentException) { }
            catch (System.IO.IOException) { }
        }

        protected override void Dispose(bool disposing)
        {
            try { base.Dispose(disposing); }
            finally
            {
                if (disposing)
                {
                    foreach (Font font in _fonts) font.Dispose();
                    _fonts.Clear();
                    if (_icon != null) _icon.Dispose();
                    _icon = null;
                }
            }
        }
    }
}
