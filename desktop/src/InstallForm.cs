using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;
using Dayflow.Windows;

namespace Dayflow.Setup
{
    internal sealed class InstallForm : DayflowForm
    {
        private readonly TextBox _path = new TextBox();
        private readonly CheckBox _shortcut = new CheckBox();
        private readonly CheckBox _launch = new CheckBox();
        private readonly Button _install = new Button();
        private readonly Button _cancel = new Button();
        private readonly Button _browse = new Button();
        private readonly ProgressBar _progress = new ProgressBar();
        private readonly Label _status = new Label();
        private bool _busy;

        internal InstallForm()
        {
            Text = "时序 Dayflow 安装程序";
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleDimensions = new SizeF(96f, 96f);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(620, 330);
            MinimumSize = new Size(480, 340);
            Font = NewFont("Microsoft YaHei UI", 10f);
            LoadAppIcon();

            TableLayoutPanel layout = new TableLayoutPanel
            {
                Dock = DockStyle.Fill, AutoScroll = true, ColumnCount = 1, Padding = new Padding(24), RowCount = 8
            };
            for (int i = 0; i < 7; i++) layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            Controls.Add(layout);
            layout.Controls.Add(LabelFor("时序 Dayflow", NewFont("Microsoft YaHei UI", 20f, FontStyle.Bold)), 0, 0);
            layout.Controls.Add(LabelFor("安装 Windows 桌面版。日程和同步数据库保存在用户数据目录。"), 0, 1);
            layout.Controls.Add(LabelFor("安装位置"), 0, 2);

            TableLayoutPanel pathRow = new TableLayoutPanel { AutoSize = true, Dock = DockStyle.Top, ColumnCount = 2 };
            pathRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            pathRow.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            _path.Dock = DockStyle.Fill;
            _path.AccessibleName = "安装位置";
            _path.Text = Environment.GetEnvironmentVariable("DAYFLOW_INSTALL_DIR") ??
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Dayflow");
            _browse.Text = "浏览…";
            _browse.AutoSize = true;
            _browse.Click += delegate
            {
                using (FolderBrowserDialog dialog = new FolderBrowserDialog())
                {
                    dialog.Description = "选择 Dayflow 安装目录";
                    if (Directory.Exists(_path.Text)) dialog.SelectedPath = _path.Text;
                    if (dialog.ShowDialog(this) == DialogResult.OK) _path.Text = dialog.SelectedPath;
                }
            };
            pathRow.Controls.Add(_path, 0, 0);
            pathRow.Controls.Add(_browse, 1, 0);
            layout.Controls.Add(pathRow, 0, 3);

            FlowLayoutPanel options = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Top };
            _shortcut.Text = "创建桌面快捷方式";
            _shortcut.Checked = true;
            _shortcut.AutoSize = _launch.AutoSize = true;
            _launch.Text = "安装完成后启动";
            _launch.Checked = String.IsNullOrEmpty(Environment.GetEnvironmentVariable("DAYFLOW_NO_LAUNCH"));
            options.Controls.AddRange(new Control[] { _shortcut, _launch });
            layout.Controls.Add(options, 0, 4);
            _progress.Dock = DockStyle.Top;
            _progress.Height = 12;
            _progress.Margin = new Padding(3, 10, 3, 4);
            layout.Controls.Add(_progress, 0, 5);
            _status.Text = "准备安装";
            _status.AutoSize = true;
            layout.Controls.Add(_status, 0, 6);

            FlowLayoutPanel actions = new FlowLayoutPanel
            {
                AutoSize = true, Anchor = AnchorStyles.Bottom | AnchorStyles.Right, FlowDirection = FlowDirection.RightToLeft
            };
            _install.Text = "安装";
            _cancel.Text = "取消";
            _install.AutoSize = _cancel.AutoSize = true;
            _install.Click += BeginInstall;
            _cancel.Click += delegate { Close(); };
            actions.Controls.AddRange(new Control[] { _cancel, _install });
            layout.Controls.Add(actions, 0, 7);
            AcceptButton = _install;
            CancelButton = _cancel;
            FormClosing += delegate(object sender, FormClosingEventArgs e) { e.Cancel = _busy; };
        }

        private static Label LabelFor(string text, Font font = null)
        {
            Label label = new Label { AutoSize = true, Text = text, Margin = new Padding(3, 3, 3, 8) };
            if (font != null) label.Font = font;
            return label;
        }

        private async void BeginInstall(object sender, EventArgs args)
        {
            if (_busy) return;
            string selected;
            try
            {
                selected = Installer.SelectInstallDir(_path.Text.Trim());
                if (Program.IsAppRunning()) throw new IOException("请先关闭运行中的 Dayflow。");
                _path.Text = selected;
                if (InstallFiles.ReadManifest(selected) != null &&
                    MessageBox.Show(this, "更新此目录中的时序 Dayflow？", Text, MessageBoxButtons.YesNo) != DialogResult.Yes)
                    return;
            }
            catch (Exception error)
            {
                MessageBox.Show(this, error.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            SetBusy(true);
            bool desktopShortcut = _shortcut.Checked;
            bool launch = _launch.Checked;
            try
            {
                await Task.Run(delegate
                {
                    Installer.Install(selected, (message, percent) => BeginInvoke(new MethodInvoker(delegate
                    {
                        _status.Text = message;
                        _progress.Value = percent;
                    })));
                    Installer.Register(selected, desktopShortcut);
                });
                _progress.Value = 100;
                _status.Text = "安装完成";
                MessageBox.Show(this, "时序 Dayflow 已安装。\n\n" + selected, Text, MessageBoxButtons.OK, MessageBoxIcon.Information);
                SetBusy(false);
                if (launch)
                {
                    using (Process.Start(new ProcessStartInfo(Path.Combine(selected, "Dayflow.exe"))
                    {
                        WorkingDirectory = selected, UseShellExecute = false
                    })) { }
                }
                Close();
            }
            catch (Exception error)
            {
                SetBusy(false);
                _status.Text = "安装未完成";
                MessageBox.Show(this, error.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void SetBusy(bool busy)
        {
            _busy = busy;
            _install.Enabled = _cancel.Enabled = _browse.Enabled = _path.Enabled = _shortcut.Enabled = _launch.Enabled = !busy;
        }
    }
}
